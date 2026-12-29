let user = {};
let logsLimit, logsOffset;

document.addEventListener('DOMContentLoaded', async function () {
    user = await checkLogin();

    if (!user) {
        window.location.href = '/about';
        return;
    }

    logsLimit = 10;
    logsOffset = 0;

    addEventListeners();
    displayUser();
    fetchLogs();
});

function addEventListeners() {
    document.getElementById('load-more').addEventListener('click', function () {
        logsOffset += logsLimit;
        fetchLogs();
    });

    document.getElementById('downloadLogsButton').addEventListener('click', function () {
        downloadLogs();
    });
}

async function fetchLogs() {
    try {
        const response = await fetch(api + '/library/manage/logs?limit=' + logsLimit + '&offset=' + logsOffset, {
            method: 'GET',
            credentials: 'include',
            headers: {
                'Content-Type': 'application/json'
            },
        });

        const { data: logs } = await response.json();

        if (logs.length === 0) {
            displayNoResults();
        } else {
            displayLogs(logs);
            if (logs.length < logsLimit) {
                displayNoResults();
            }
        }
    } catch (error) {
        console.error('Error fetching logs:', error);
    }
}

function displayLogs(logs) {
    const logContainer = document.getElementById('logs');
    logs.forEach(log => {
        const logElement = createLogElement(log);
        logContainer.appendChild(logElement);
    });
}

function displayNoResults() {
    const logsContainer = document.getElementById('logs');
    const notice = document.createElement('div');
    notice.className = 'p-4 bg-[#1F1F1F] mx-4 rounded-md text-white text-center mb-4';
    notice.textContent = 'End of logs';
    logsContainer.appendChild(notice);
    document.getElementById('load-more').classList.add('hidden');
}

function createLogElement(log) {
    const logElement = document.createElement('div');
    logElement.className = 'bg-[#1F1F1F] p-6 rounded-lg shadow-md mb-4 mx-4';

    const header = document.createElement('div');
    header.className = 'flex items-center mb-2';

    const changeLabel = document.createElement('span');
    changeLabel.className = `font-bold ${getChangeTypeColor(log.change_type)}`;
    changeLabel.textContent = `${String(log.change_type || '').toUpperCase()} `;

    const resourceLabel = document.createElement('span');
    resourceLabel.className = 'text-gray-400';
    resourceLabel.textContent = `entry in ${String(log.resource_type || '').toUpperCase()}`;

    changeLabel.appendChild(resourceLabel);
    header.appendChild(changeLabel);
    logElement.appendChild(header);

    if (log.change_type !== 'new' && log.old_data !== null && log.old_data !== undefined) {
        logElement.appendChild(createDataElement(log.old_data));
    }
    if (log.change_type !== 'delete' && log.new_data !== null && log.new_data !== undefined) {
        logElement.appendChild(createDataElement(log.new_data));
    }

    const timestamp = document.createElement('div');
    timestamp.className = 'text-gray-400';
    timestamp.textContent = new Date(log.created_at).toLocaleString();
    logElement.appendChild(timestamp);

    return logElement;
}

function getChangeTypeColor(changeType) {
    switch (changeType) {
        case 'new':
            return 'text-green-500';
        case 'update':
            return 'text-yellow-500';
        case 'delete':
            return 'text-red-500';
        default:
            return 'text-gray-300';
    }
}

function formatDate(dateString) {
    return new Date(dateString).toLocaleDateString();
}

function createDataElement(data) {
    let parsedData = data;
    if (typeof parsedData === 'string') {
        try {
            parsedData = JSON.parse(parsedData);
        } catch {
            // Leave raw string as-is
        }
    }

    const formattedData = parsedData && typeof parsedData === 'object' ? { ...parsedData } : parsedData;
    if (formattedData && typeof formattedData === 'object') {
        if (formattedData.started_reading) formattedData.started_reading = formatDate(formattedData.started_reading);
        if (formattedData.ended_reading) formattedData.ended_reading = formatDate(formattedData.ended_reading);
        if (formattedData.date) formattedData.date = formatDate(formattedData.date);
    }

    const wrapper = document.createElement('div');
    wrapper.className = 'text-white mb-2 overflow-x-auto';

    const pre = document.createElement('pre');
    pre.className = 'bg-[#2A2A2A] p-2 rounded-sm whitespace-pre-wrap md:whitespace-pre';
    pre.textContent = typeof formattedData === 'string'
        ? formattedData
        : JSON.stringify(formattedData, null, 2);

    wrapper.appendChild(pre);
    return wrapper;
}

async function downloadLogs() {
    try {
        const response = await fetch(api + '/library/manage/logs?all=true', {
            method: 'GET',
            credentials: 'include',
            headers: {
                'Content-Type': 'application/json'
            },
        });
        if (!response.ok) {
            throw new Error(`Failed to download logs (${response.status})`);
        }

        const blob = await response.blob();
        const url = window.URL.createObjectURL(blob);
        const a = document.createElement('a');
        try {
            a.href = url;
            a.download = 'logs.json';
            document.body.appendChild(a);
            a.click();
        } finally {
            a.remove();
            window.URL.revokeObjectURL(url);
        }
    } catch (error) {
        console.error('Error fetching logs:', error);
    }
}