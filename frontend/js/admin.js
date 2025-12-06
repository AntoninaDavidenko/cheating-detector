const API_URL = 'https://cheating-detection-api-841915079828.europe-west1.run.app/';

let allSessions = [];
let filteredSessions = [];

window.addEventListener('load', async function() {
    console.log('Admin panel loading...');

    const user = await requireAuth();

    if (!user) {
        window.location.href = 'login.html';
        return;
    }

    if (user.role !== 'admin') {
        alert('Доступ заборонено.');
        window.location.href = 'session.html';
        return;
    }

    console.log('Admin authenticated:', user);
    document.getElementById('adminName').textContent = user.username || user.email;

    await loadSessions();
});

async function loadSessions() {
    console.log('Loading all sessions...');

    document.getElementById('loadingIndicator').style.display = 'block';
    document.getElementById('noDataIndicator').style.display = 'none';
    document.getElementById('sessionsTable').style.display = 'none';

    try {
        const { data: { session } } = await supabaseClient.auth.getSession();
        const token = session.access_token;

        const response = await fetch(`${API_URL}/api/admin/sessions`, {
            headers: {
                'Authorization': `Bearer ${token}`
            }
        });

        if (!response.ok) {
            throw new Error('Не вдалося завантажити сесії');
        }

        allSessions = await response.json();
        console.log('Loaded sessions:', allSessions);

        applyFilters();

        updateStatistics();

    } catch (error) {
        console.error('Error loading sessions:', error);
        document.getElementById('loadingIndicator').innerHTML =
            '<p style="color: red;">Помилка завантаженя даних: ' + error.message + '</p>';
    }
}

function applyFilters() {
    const statusFilter = document.getElementById('filterStatus').value;
    const userFilter = document.getElementById('filterUser').value.toLowerCase();
    const warningsFilter = document.getElementById('filterWarnings').value;

    filteredSessions = allSessions.filter(session => {
        if (statusFilter !== 'all' && session.status !== statusFilter) {
            return false;
        }

        if (userFilter && !session.username.toLowerCase().includes(userFilter)) {
            return false;
        }

        if (warningsFilter !== 'all' && session.cheating_attempts != warningsFilter) {
            return false;
        }

        return true;
    });

    console.log('Filtered sessions:', filteredSessions.length);
    renderSessions();
}

function renderSessions() {
    const tbody = document.getElementById('sessionsTableBody');
    const loadingIndicator = document.getElementById('loadingIndicator');
    const noDataIndicator = document.getElementById('noDataIndicator');
    const table = document.getElementById('sessionsTable');

    loadingIndicator.style.display = 'none';

    if (filteredSessions.length === 0) {
        noDataIndicator.style.display = 'block';
        table.style.display = 'none';
        return;
    }

    noDataIndicator.style.display = 'none';
    table.style.display = 'table';

    tbody.innerHTML = '';

    filteredSessions.forEach(session => {
        const row = document.createElement('tr');

        const startDate = new Date(session.start_time);
        const dateStr = startDate.toLocaleString('ru-RU', {
            day: '2-digit',
            month: '2-digit',
            year: 'numeric',
            hour: '2-digit',
            minute: '2-digit'
        });

        let durationStr = '-';
        if (session.duration_seconds) {
            const hours = Math.floor(session.duration_seconds / 3600);
            const minutes = Math.floor((session.duration_seconds % 3600) / 60);
            const seconds = session.duration_seconds % 60;

            if (hours > 0) {
                durationStr = `${hours}ч ${minutes}м ${seconds}с`;
            } else if (minutes > 0) {
                durationStr = `${minutes}м ${seconds}с`;
            } else {
                durationStr = `${seconds}с`;
            }
        }

        let statusClass = 'status-completed';
        let statusText = 'Завершено';

        if (session.status === 'terminated') {
            statusClass = 'status-terminated';
            statusText = 'Перервано';
        } else if (session.status === 'in_progress') {
            statusClass = 'status-in-progress';
            statusText = 'В процесі';
        }

        const warningClass = `warnings-${session.cheating_attempts}`;

        row.innerHTML = `
            <td><strong>${session.username || 'Невідомо'}</strong></td>
            <td>${session.user_email || '-'}</td>
            <td>${dateStr}</td>
            <td>${durationStr}</td>
            <td>
                <span class="warning-badge ${warningClass}">
                    ${session.cheating_attempts} / 3
                </span>
            </td>
            <td>
                <span class="status-badge ${statusClass}">
                    ${statusText}
                </span>
            </td>
        `;

        tbody.appendChild(row);
    });
}

function updateStatistics() {
    const total = allSessions.length;
    const completed = allSessions.filter(s => s.status === 'completed').length;
    const terminated = allSessions.filter(s => s.status === 'terminated').length;
    const totalWarnings = allSessions.reduce((sum, s) => sum + (s.cheating_attempts || 0), 0);

    document.getElementById('totalSessions').textContent = total;
    document.getElementById('completedSessions').textContent = completed;
    document.getElementById('terminatedSessions').textContent = terminated;
    document.getElementById('totalWarnings').textContent = totalWarnings;
}

setInterval(() => {
    console.log('Auto-refreshing sessions...');
    loadSessions();
}, 30000);