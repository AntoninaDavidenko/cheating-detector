let faceMesh = null;
let camera = null;
let calibrationData = {
    topLeft: [],
    topRight: [],
    bottomRight: [],
    bottomLeft: [],
    center: []
};
let calibrationBounds = null;
let isCalibrating = false;
let calibrationStep = 0;
let isMonitoring = false;
let calibrationDot = null;
let calibrationOverlay = null;

let cloudWebSocket = null;
let cloudConnected = false;

const CALIBRATION_POSITIONS = [
    { x: 30, y: 30, position: 'absolute', label: 'Верхній лівий кут', key: 'topLeft' },
    { x: window.innerWidth - 50, y: 30, position: 'absolute', label: 'Верхній правий кут', key: 'topRight' },
    { x: window.innerWidth - 50, y: window.innerHeight - 30, position: 'absolute', label: 'Нижній правий кут', key: 'bottomRight' },
    { x: 30, y: window.innerHeight - 30, position: 'absolute', label: 'Нижній лівий кут', key: 'bottomLeft' },
    { x: window.innerWidth / 2, y: window.innerHeight / 2, position: 'absolute', label: 'Центр екрана', key: 'center' }
];

const SAMPLES_PER_POINT = 30;

async function connectToCloudMonitoring(sessionId) {
    console.log('[EDGE→CLOUD] Connecting to cloud validation service...');

    const wsUrl = `wss://cheating-detection-api-841915079828.europe-west1.run.app/ws/monitor/${sessionId}`;
    cloudWebSocket = new WebSocket(wsUrl);

    cloudWebSocket.onopen = () => {
        console.log('[EDGE→CLOUD] Connected!');
        cloudConnected = true;

        if (calibrationBounds) {
            console.log('[EDGE→CLOUD] Sending calibration bounds:', calibrationBounds);
            cloudWebSocket.send(JSON.stringify({
                calibration_bounds: calibrationBounds
            }));
        } else {
            console.error('[EDGE] ERROR: calibrationBounds not set!');
        }
    };

    cloudWebSocket.onmessage = (event) => {
        const message = JSON.parse(event.data);
        console.log('[CLOUD→EDGE] Decision:', message);

        if (message.action === 'violation_started') {
            currentViolationStatus = 'violation_started';
            currentViolationDuration = 0;
            updateViolationWarning(true, 0);
            console.log('[CLOUD] Violation started');

        } else if (message.action === 'violation_in_progress') {
            currentViolationStatus = 'violation_in_progress';
            currentViolationDuration = message.duration;
            updateViolationWarning(true, message.duration);
            console.log(`[CLOUD] Violation in progress: ${message.duration.toFixed(1)}s`);

        } else if (message.action === 'violation_cancelled') {
            currentViolationStatus = null;
            currentViolationDuration = 0;
            updateViolationWarning(false, 0);
            console.log(`[CLOUD] Violation cancelled after ${message.duration.toFixed(1)}s`);

        } else if (message.action === 'ok') {
            currentViolationStatus = null;
            currentViolationDuration = 0;
            updateViolationWarning(false, 0);

        } else if (message.action === 'calibration_received') {
            console.log('[CLOUD→EDGE] Cloud received calibration bounds');
            showAlert('Облако готове до моніторингу', 'warning');

        } else if (message.action === 'waiting_for_calibration') {
            console.warn('[CLOUD→EDGE] Cloud is still waiting for calibration');

        } else if (message.action === 'warn') {
            currentViolationStatus = null;
            currentViolationDuration = 0;
            updateViolationWarning(false, 0);
            addWarning();
            showAlert(`Попередження ${message.warning_count}/3 від хмарної системи`, 'warning');

        } else if (message.action === 'terminate') {
            currentViolationStatus = null;
            updateViolationWarning(false, 0);
            showAlert('Сервер завершив сесію: перевищено ліміт попереджень', 'danger');
            endSession(true);
        }
    };

    cloudWebSocket.onerror = (error) => {
        console.error('[EDGE→CLOUD] Connection error:', error);
        cloudConnected = false;
        showAlert('Втрачено зв\'язок з сервером', 'danger');
    };

    cloudWebSocket.onclose = () => {
        console.log('[EDGE→CLOUD] Disconnected');
        cloudConnected = false;
    };
}

function updateViolationWarning(show, duration) {
    const warningElement = document.getElementById('violationWarning');
    if (!warningElement) return;

    if (show) {
        warningElement.textContent = `Поверніть погляд! ${duration.toFixed(1)}s`;
        warningElement.classList.add('active');
    } else {
        warningElement.classList.remove('active');
    }
}

function sendCalibrationBoundsToCloud(bounds) {
    if (cloudConnected && cloudWebSocket && cloudWebSocket.readyState === WebSocket.OPEN) {
        console.log('[EDGE→CLOUD] Sending calibration bounds...');
        cloudWebSocket.send(JSON.stringify({
            calibration_bounds: bounds
        }));
    }
}

function sendGazeToCloud(x, y) {
    if (cloudConnected && cloudWebSocket && cloudWebSocket.readyState === WebSocket.OPEN) {
        cloudWebSocket.send(JSON.stringify({
            x: x,
            y: y,
            timestamp: Date.now()
        }));
    }
}

function disconnectFromCloud() {
    if (cloudWebSocket) {
        cloudWebSocket.close();
        cloudWebSocket = null;
        cloudConnected = false;
    }
}

function initFaceMesh() {
    console.log('[EDGE] Initializing MediaPipe Face Mesh...');

    faceMesh = new FaceMesh({
        locateFile: (file) => {
            return `https://cdn.jsdelivr.net/npm/@mediapipe/face_mesh/${file}`;
        }
    });

    faceMesh.setOptions({
        maxNumFaces: 1,
        refineLandmarks: true,
        minDetectionConfidence: 0.5,
        minTrackingConfidence: 0.5
    });

    faceMesh.onResults(onFaceMeshResults);

    console.log('[EDGE] Face Mesh initialized');
}

function onFaceMeshResults(results) {
    const canvas = document.getElementById('overlay');
    const ctx = canvas.getContext('2d');
    const video = document.getElementById('webcam');

    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    if (results.multiFaceLandmarks && results.multiFaceLandmarks.length > 0) {
        const landmarks = results.multiFaceLandmarks[0];

        drawFaceLandmarks(ctx, landmarks, canvas.width, canvas.height);

        const gazeDirection = getGazeDirection(landmarks);

        if (isCalibrating) {
            handleCalibration(gazeDirection);
        } else if (isMonitoring) {
            handleMonitoring(ctx, gazeDirection);
        }
    } else {
        if (isMonitoring) {
            handleNoFaceDetected();
        }
    }
}

function drawFaceLandmarks(ctx, landmarks, width, height) {
    const leftIris = landmarks[468];
    const rightIris = landmarks[473];

    if (leftIris) {
        ctx.fillStyle = '#dfe453';
        ctx.beginPath();
        ctx.arc(leftIris.x * width, leftIris.y * height, 4, 0, 2 * Math.PI);
        ctx.fill();
    }

    if (rightIris) {
        ctx.fillStyle = '#dfe453';
        ctx.beginPath();
        ctx.arc(rightIris.x * width, rightIris.y * height, 4, 0, 2 * Math.PI);
        ctx.fill();
    }
}

function drawEye(ctx, landmarks, indices, width, height, color) {
    ctx.strokeStyle = color;
    ctx.lineWidth = 2;
    ctx.beginPath();

    indices.forEach((index, i) => {
        const point = landmarks[index];
        const x = point.x * width;
        const y = point.y * height;

        if (i === 0) {
            ctx.moveTo(x, y);
        } else {
            ctx.lineTo(x, y);
        }
    });

    ctx.closePath();
    ctx.stroke();
}

function getGazeDirection(landmarks) {
    const leftIris = landmarks[468];
    const rightIris = landmarks[473];

    const leftEyeLeft = landmarks[33];
    const leftEyeRight = landmarks[133];
    const rightEyeLeft = landmarks[362];
    const rightEyeRight = landmarks[263];

    const leftEyeBottom = landmarks[145];
    const rightEyeBottom = landmarks[374];

    if (!leftIris || !rightIris) return null;

    const leftGazeX = (leftIris.x - leftEyeLeft.x) / (leftEyeRight.x - leftEyeLeft.x);
    const rightGazeX = (rightIris.x - rightEyeLeft.x) / (rightEyeRight.x - rightEyeLeft.x);

    const leftEyeHeight = Math.abs(leftEyeRight.y - leftEyeLeft.y);
    const rightEyeHeight = Math.abs(rightEyeRight.y - rightEyeLeft.y);

    const leftGazeY = (leftEyeBottom.y - leftIris.y) / leftEyeHeight;
    const rightGazeY = (rightEyeBottom.y - rightIris.y) / rightEyeHeight;

    const gazeX = (leftGazeX + rightGazeX) / 2;
    const gazeY = (leftGazeY + rightGazeY) / 2;

    return { x: gazeX, y: gazeY };
}


function createCalibrationOverlay() {
    const header = document.querySelector('header');
    if (header) {
        header.style.display = 'none';
    }

    calibrationOverlay = document.createElement('div');
    calibrationOverlay.style.position = 'fixed';
    calibrationOverlay.style.top = '0';
    calibrationOverlay.style.left = '0';
    calibrationOverlay.style.width = '100vw';
    calibrationOverlay.style.height = '100vh';
    calibrationOverlay.style.backgroundColor = 'rgba(0, 0, 0, 0.8)';
    calibrationOverlay.style.zIndex = '9999';
    calibrationOverlay.style.display = 'flex';
    calibrationOverlay.style.flexDirection = 'column';
    calibrationOverlay.style.justifyContent = 'center';
    calibrationOverlay.style.alignItems = 'center';

    const instruction = document.createElement('div');
    instruction.id = 'calibrationInstruction';
    instruction.style.color = 'white';
    instruction.style.fontSize = '32px';
    instruction.style.fontWeight = 'bold';
    instruction.style.marginBottom = '20px';
    instruction.style.textAlign = 'center';
    instruction.style.textShadow = '2px 2px 4px rgba(0,0,0,0.8)';
    calibrationOverlay.appendChild(instruction);

    calibrationDot = document.createElement('div');
    calibrationDot.style.width = '30px';
    calibrationDot.style.height = '30px';
    calibrationDot.style.backgroundColor = '#ff0000';
    calibrationDot.style.borderRadius = '50%';
    calibrationDot.style.position = 'absolute';
    calibrationDot.style.boxShadow = '0 0 20px rgba(255, 0, 0, 0.8)';
    calibrationDot.style.animation = 'pulse 1s infinite';
    calibrationOverlay.appendChild(calibrationDot);

    const style = document.createElement('style');
    style.textContent = `
        @keyframes pulse {
            0%, 100% { transform: scale(1); opacity: 1; }
            50% { transform: scale(1.3); opacity: 0.7; }
        }
    `;
    document.head.appendChild(style);

    document.body.appendChild(calibrationOverlay);
}

function removeCalibrationOverlay() {
    const header = document.querySelector('header');
    if (header) {
        header.style.display = 'flex';
    }

    if (calibrationOverlay) {
        calibrationOverlay.remove();
        calibrationOverlay = null;
        calibrationDot = null;
    }
}

function beginCalibration() {
    isCalibrating = true;
    calibrationStep = 0;
    calibrationData = {
        topLeft: [],
        topRight: [],
        bottomRight: [],
        bottomLeft: [],
        center: []
    };

    createCalibrationOverlay();

    const firstPos = CALIBRATION_POSITIONS[0];
    calibrationDot.style.left = (firstPos.x - 15) + 'px';
    calibrationDot.style.top = (firstPos.y - 15) + 'px';

    document.getElementById('sessionPhase').textContent = 'Калібрування';
}

function handleCalibration(gazeDirection) {
    if (!gazeDirection) return;

    if (calibrationStep >= CALIBRATION_POSITIONS.length) {
        finishCalibration();
        return;
    }

    const position = CALIBRATION_POSITIONS[calibrationStep];
    const key = position.key;

    calibrationData[key].push({
        x: gazeDirection.x,
        y: gazeDirection.y,
        timestamp: Date.now()
    });

    const progress = calibrationData[key].length;
    const instruction = document.getElementById('calibrationInstruction');
    instruction.textContent = `${position.label}\nДивіться на червону точку (${progress}/${SAMPLES_PER_POINT})`;

    if (calibrationData[key].length >= SAMPLES_PER_POINT) {
        calibrationStep++;

        if (calibrationStep < CALIBRATION_POSITIONS.length) {
            const nextPos = CALIBRATION_POSITIONS[calibrationStep];
            calibrationDot.style.left = (nextPos.x - 15) + 'px';
            calibrationDot.style.top = (nextPos.y - 15) + 'px';
        }
    }
}

function finishCalibration() {
    console.log('[EDGE] Calibration finished', calibrationData);
    isCalibrating = false;

    const avgData = {};
    for (let key in calibrationData) {
        const samples = calibrationData[key];
        const avgX = samples.reduce((sum, s) => sum + s.x, 0) / samples.length;
        const avgY = samples.reduce((sum, s) => sum + s.y, 0) / samples.length;
        avgData[key] = { x: avgX, y: avgY };
    }

    console.log('[EDGE] Average calibration data:', avgData);

    const margin = 0.1;

    calibrationBounds = {
        left: avgData.topLeft.x - margin,
        right: avgData.topRight.x + margin,
        top: Math.min(avgData.topLeft.y, avgData.topRight.y) - margin,
        bottom: Math.max(avgData.bottomLeft.y, avgData.bottomRight.y) + margin
    };

    console.log('[EDGE] Calibration bounds:', calibrationBounds);

    removeCalibrationOverlay();

    sendCalibrationBoundsToCloud(calibrationBounds);

    saveCalibrationData();

    isMonitoring = true;
    document.getElementById('sessionPhase').textContent = 'Моніторинг активний';
    showAlert('Калібрування завершено! Сервер починає моніторинг.', 'warning');
}

async function saveCalibrationData() {
    if (!currentSessionId) return;

    try {
        const { data: { session } } = await supabaseClient.auth.getSession();
        const token = session.access_token;

        await fetch(`${API_URL}/api/sessions/${currentSessionId}`, {
            method: 'PATCH',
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

        console.log('[EDGE] Calibration data saved to database');
    } catch (error) {
        console.error('[EDGE] Failed to save calibration:', error);
    }
}

let currentViolationStatus = null;
let currentViolationDuration = 0;

function handleMonitoring(ctx, gazeDirection) {
    if (!gazeDirection) return;

    sendGazeToCloud(gazeDirection.x, gazeDirection.y);

    const canvas = document.getElementById('overlay');

    if (currentViolationStatus === 'violation_in_progress' ||
        currentViolationStatus === 'violation_started') {
        ctx.strokeStyle = '#ff0000';
        ctx.lineWidth = 10;
        ctx.strokeRect(5, 5, canvas.width - 10, canvas.height - 10);
    } else {
        ctx.strokeStyle = '#00ff00';
        ctx.lineWidth = 10;
        ctx.strokeRect(5, 5, canvas.width - 10, canvas.height - 10);
    }

    ctx.fillStyle = '#ffffff';
    ctx.font = '14px Arial';
    ctx.textAlign = 'left';
    ctx.fillText(`[EDGE] Sending: X=${gazeDirection.x.toFixed(2)}, Y=${gazeDirection.y.toFixed(2)}`, 10, 20);
    ctx.fillText(`[CLOUD] Connected: ${cloudConnected ? '✓ Validating...' : '✗ Offline'}`, 10, 40);

    if (calibrationBounds) {
        ctx.fillText(`Bounds: L=${calibrationBounds.left.toFixed(2)}, R=${calibrationBounds.right.toFixed(2)}`, 10, 60);
        ctx.fillText(`Bounds: T=${calibrationBounds.top.toFixed(2)}, B=${calibrationBounds.bottom.toFixed(2)}`, 10, 80);
    }
}

function handleNoFaceDetected() {
    const canvas = document.getElementById('overlay');
    const ctx = canvas.getContext('2d');

    ctx.strokeStyle = '#ff0000';
    ctx.lineWidth = 10;
    ctx.strokeRect(5, 5, canvas.width - 10, canvas.height - 10);

    ctx.fillStyle = '#ff0000';
    ctx.font = 'bold 36px Arial';
    ctx.textAlign = 'center';
    ctx.fillText('Обличчя не виявлено', canvas.width / 2, canvas.height / 2);

    sendGazeToCloud(0, 0);
}

async function startMediaPipeCamera() {
    const video = document.getElementById('webcam');

    camera = new Camera(video, {
        onFrame: async () => {
            await faceMesh.send({ image: video });
        },
        width: 640,
        height: 480
    });

    await camera.start();
    console.log('[EDGE] MediaPipe camera started');
}

function stopMonitoring() {
    console.log('[EDGE] Stopping monitoring...');

    isMonitoring = false;
    isCalibrating = false;

    disconnectFromCloud();
    removeCalibrationOverlay();
    updateViolationWarning(false, 0);

    if (camera) {
        camera.stop();
        camera = null;
    }

    if (faceMesh) {
        faceMesh.close();
        faceMesh = null;
    }
}

function resetFaceDetectionState() {
    console.log('[EDGE] Resetting face detection state...');

    if (camera) {
        camera.stop();
        camera = null;
    }

    if (faceMesh) {
        faceMesh.close();
        faceMesh = null;
    }

    calibrationData = {
        topLeft: [],
        topRight: [],
        bottomRight: [],
        bottomLeft: [],
        center: []
    };

    calibrationBounds = null;
    isCalibrating = false;
    calibrationStep = 0;
    isMonitoring = false;

    removeCalibrationOverlay();

    currentViolationStatus = null;
    currentViolationDuration = 0;
    updateViolationWarning(false, 0);

    disconnectFromCloud();

    console.log('[EDGE] Face detection state reset complete');
}