let currentUser = null;
let currentSessionId = null;
let sessionStartTime = null;
let warningCount = 0;
let durationInterval = null;
let webcamStream = null;

const API_URL = 'https://cheating-detection-api-841915079828.europe-west1.run.app/';

window.addEventListener('load', async function() {
    console.log('Page loaded, checking auth...');
    currentUser = await requireAuth();

    if (currentUser) {
        console.log('User authenticated:', currentUser);
        document.getElementById('username').textContent = currentUser.username || 'Користувач';
    }
});

async function startSession() {
    console.log('Starting session...');

    try {
        initFaceMesh();

        console.log('Starting MediaPipe camera...');

        document.getElementById('videoContainer').style.display = 'block';

        await startMediaPipeCamera();

        document.getElementById('sessionPhase').textContent = 'Камера активована';

        document.getElementById('sessionStatus').textContent = 'Підготовка';
        document.getElementById('sessionPhase').textContent = 'Готово до калібрування';
        document.getElementById('startBtn').disabled = true;
        document.getElementById('calibrateBtn').disabled = false;
        document.getElementById('endBtn').disabled = false;

        showAlert('Камера запущена! Тепер пройдіть калібрування.', 'warning');

    } catch (error) {
        console.error('ERROR in startSession:', error);
        showAlert('Помилка: ' + error.message, 'danger');
    }
}

async function startCalibration() {
    console.log('Starting real calibration...');
    document.getElementById('calibrateBtn').disabled = true;

    beginCalibration();

    const calibrationTime = CALIBRATION_POSITIONS.length * 2000 + 1000;

    setTimeout(async () => {
        console.log('[SESSION] Calibration finished!');

        await createSessionInDB();

        if (currentSessionId) {
            sessionStartTime = Date.now();
            startDurationTimer();

            console.log('[SESSION] Connecting to cloud...');
            await connectToCloudMonitoring(currentSessionId);

            document.getElementById('sessionStatus').textContent = 'Активна';
        } else {
            showAlert('Помилка створення сесії в БД', 'danger');
        }
    }, calibrationTime);
}

async function createSessionInDB() {
    console.log('[SESSION] Creating session in database...');

    try {
        const { data: { session } } = await supabaseClient.auth.getSession();

        if (!session) {
            throw new Error('Немає активної сесії авторизації');
        }

        const token = session.access_token;

        const response = await fetch(`${API_URL}/api/sessions`, {
            method: 'POST',
            headers: {
                'Authorization': `Bearer ${token}`,
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({
                calibration_data: {
                    bounds: calibrationBounds,
                    rawData: calibrationData
                }
            })
        });

        if (!response.ok) {
            const errorText = await response.text();
            throw new Error('Не вдалося створити сесію: ' + errorText);
        }

        const sessionData = await response.json();
        console.log('[SESSION] Session created in DB:', sessionData);
        currentSessionId = sessionData.id;

    } catch (error) {
        console.error('[SESSION] ERROR creating session:', error);
        showAlert('Помилка створення сесії ' + error.message, 'danger');
    }
}

function startDurationTimer() {
    durationInterval = setInterval(() => {
        const elapsed = Date.now() - sessionStartTime;
        const hours = Math.floor(elapsed / 3600000);
        const minutes = Math.floor((elapsed % 3600000) / 60000);
        const seconds = Math.floor((elapsed % 60000) / 1000);

        const timeString =
            String(hours).padStart(2, '0') + ':' +
            String(minutes).padStart(2, '0') + ':' +
            String(seconds).padStart(2, '0');

        document.getElementById('sessionDuration').textContent = timeString;
    }, 1000);
}

function addWarning() {
    console.log('Adding warning, current count:', warningCount);
    warningCount++;

    const badge = document.getElementById('warningCount');
    badge.textContent = `${warningCount} / 3`;
    badge.className = `warning-badge warning-${warningCount}`;

    if (warningCount < 3) {
        showAlert(`Попередження ${warningCount}/3: Поверніть погляд на екран!`, 'warning');
    } else {
        showAlert('Спроби вичерпані. Сесія завершена', 'danger');
        endSession(true);
    }
}

async function endSession(forced = false) {
    console.log('Ending session, forced:', forced);

    disconnectFromCloud();

    if (typeof stopMonitoring === 'function') {
        stopMonitoring();
    }

    try {
        if (durationInterval) {
            clearInterval(durationInterval);
            durationInterval = null;
        }

        if (currentSessionId && sessionStartTime) {
            console.log('Updating session in database...');
            const { data: { session } } = await supabaseClient.auth.getSession();
            const token = session.access_token;

            const durationSeconds = Math.floor((Date.now() - sessionStartTime) / 1000);

            const response = await fetch(`${API_URL}/api/sessions/${currentSessionId}`, {
                method: 'PATCH',
                headers: {
                    'Authorization': `Bearer ${token}`,
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify({
                    status: forced ? 'terminated' : 'completed',
                    cheating_attempts: warningCount,
                    duration_seconds: durationSeconds
                })
            });

            if (!response.ok) {
                const errorText = await response.text();
                console.error('Update error:', errorText);
            } else {
                console.log('Session ended successfully');
            }
        }

        resetSessionState();

        document.getElementById('videoContainer').style.display = 'none';
        document.getElementById('sessionStatus').textContent = forced ? 'Перервана' : 'Завершена';
        document.getElementById('sessionPhase').textContent = forced ? 'Сесія завершена через порушення' : 'Сесія успішно завершена';
        document.getElementById('sessionDuration').textContent = '00:00:00';
        document.getElementById('startBtn').disabled = false;
        document.getElementById('calibrateBtn').disabled = true;
        document.getElementById('endBtn').disabled = true;

        const badge = document.getElementById('warningCount');
        badge.textContent = '0 / 3';
        badge.className = 'warning-badge warning-0';

        showAlert(
            forced
                ? 'Сесія перервана через вичерпання спроб.'
                : 'Сесія успішно завершена!',
            forced ? 'danger' : 'warning'
        );

    } catch (error) {
        console.error('ERROR in endSession:', error);
        showAlert('Помилка при завершені сесії: ' + error.message, 'danger');
    }
}

function resetSessionState() {
    console.log('[SESSION] Resetting all state...');

    currentSessionId = null;
    sessionStartTime = null;
    warningCount = 0;

    if (typeof resetFaceDetectionState === 'function') {
        resetFaceDetectionState();
    }

    if (camera) {
        camera.stop();
        camera = null;
    }

    console.log('[SESSION] State reset complete');
}

function showAlert(message, type = 'warning') {
    console.log('Alert:', type, message);
    const container = document.getElementById('alertContainer');
    const alert = document.createElement('div');
    alert.className = `alert alert-${type}`;
    alert.style.maxWidth = '640px';
    alert.style.margin = '0 auto';
    alert.textContent = message;
    container.innerHTML = '';
    container.appendChild(alert);

    setTimeout(() => {
        alert.remove();
    }, 5000);
}

window.addEventListener('beforeunload', async function(e) {
    if (currentSessionId && sessionStartTime) {
        console.log('[SESSION] Page closing, ending session...');

        const { data: { session } } = await supabaseClient.auth.getSession();
        const token = session?.access_token;

        if (token) {
            const durationSeconds = Math.floor((Date.now() - sessionStartTime) / 1000);

            const data = JSON.stringify({
                status: 'completed',
                cheating_attempts: warningCount,
                duration_seconds: durationSeconds
            });

            navigator.sendBeacon(
                `${API_URL}/api/sessions/${currentSessionId}/close`,
                new Blob([data], { type: 'application/json' })
            );
        }
    }
});

window.addEventListener('load', function() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        console.error('getUserMedia not supported');
        showAlert('Ваш браузер не підтримує доступ до камери.', 'danger');
    } else {
        console.log('getUserMedia is supported');
    }
});

document.addEventListener('DOMContentLoaded', function() {
    const modal = document.getElementById("instructionModal");
    const btn = document.getElementById("instruction-button");
    const span = document.getElementsByClassName("close")[0];

    if (btn && modal && span) {
        btn.onclick = function() {
            modal.style.display = "block";
        }

        span.onclick = function() {
            modal.style.display = "none";
        }

        window.onclick = function(event) {
            if (event.target == modal) {
                modal.style.display = "none";
            }
        }
    }
});