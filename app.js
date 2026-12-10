import { STC_VID, STC_PID, StcProgrammer, loadFirmware } from './stc-protocol.js?v=webhid-20261210-2';

const $ = (id) => document.getElementById(id);
const ui = {
  support: $('support'), firmwareStatus: $('firmware-status'), connect: $('connect'),
  deviceStatus: $('device-status'), confirm: $('confirm'), flash: $('flash'), stop: $('stop'),
  progress: $('progress'), progressText: $('progress-text'), progressCount: $('progress-count'),
  log: $('log'), clearLog: $('clear-log'),
};

let firmwarePromise;
let programmer;
let flashing = false;
let connected = false;

function log(message) {
  const time = new Date().toLocaleTimeString([], { hour12: false });
  ui.log.textContent += `\n[${time}] ${message}`;
  ui.log.scrollTop = ui.log.scrollHeight;
}

function setSupportError(message) {
  ui.support.textContent = message;
  ui.support.classList.remove('hidden');
}

function updateFlashButton() {
  ui.flash.disabled = flashing || !connected || !ui.confirm.checked;
}

function setConnected(value, text) {
  connected = value;
  ui.deviceStatus.textContent = text || (value ? 'Connected' : 'Not connected');
  ui.deviceStatus.classList.toggle('connected', value);
  ui.connect.disabled = flashing;
  updateFlashButton();
}

function showError(error) {
  console.error(error);
  log(`ERROR: ${error?.message || String(error)}`);
  ui.progressText.textContent = 'Stopped — see activity log';
}

function firmware() {
  firmwarePromise ||= loadFirmware().then((bytes) => {
    ui.firmwareStatus.textContent = 'Verified';
    ui.firmwareStatus.className = 'badge valid';
    log('Bundled firmware size and SHA-256 verified.');
    return bytes;
  }).catch((error) => {
    firmwarePromise = undefined;
    ui.firmwareStatus.textContent = 'Invalid';
    ui.firmwareStatus.className = 'badge invalid';
    throw error;
  });
  return firmwarePromise;
}

function updateProgress({ phase, completed, total }) {
  if (phase === 'erase') {
    ui.progress.value = 0;
    ui.progressCount.textContent = '';
    ui.progressText.textContent = 'Erasing application area…';
    return;
  }
  ui.progress.value = (completed / total) * 100;
  ui.progressCount.textContent = `${completed}/${total} pages`;
  ui.progressText.textContent = phase === 'complete' ? 'Finalizing…' : 'Writing encrypted firmware';
}

async function connect() {
  if (flashing) return;
  ui.connect.disabled = true;
  try {
    if (programmer) {
      await programmer.close();
      programmer = undefined;
    }
    setConnected(false, 'Select STC USB Writer…');
    const devices = await navigator.hid.requestDevice({
      filters: [{ vendorId: STC_VID, productId: STC_PID }],
    });
    if (!devices.length) throw new Error('No STC USB Writer was selected.');
    const device = devices[0];
    await device.open();
    programmer = new StcProgrammer(device, { onLog: log, onProgress: updateProgress });
    setConnected(true, `${device.productName || 'STC USB Writer'} · HID open`);
    ui.progressText.textContent = 'HID open; firmware and MCU checks run before erase';
    log('WebHID opened. No bootloader commands have been sent.');
  } catch (error) {
    setConnected(false);
    showError(error);
  } finally {
    ui.connect.disabled = flashing;
    updateFlashButton();
  }
}

async function flash() {
  if (flashing || !programmer || !connected || !ui.confirm.checked) return;
  flashing = true;
  ui.stop.classList.remove('hidden');
  ui.stop.disabled = false;
  ui.connect.disabled = true;
  updateFlashButton();

  try {
    const image = await firmware();
    ui.progressText.textContent = 'Identifying MCU before erase…';
    const info = await programmer.connect();
    setConnected(true, `${info.chipName} · ${info.version}`);
    await programmer.flash(image);
    await programmer.finish();
    ui.progressText.textContent = 'Upload accepted by bootloader';
    setConnected(false, 'Upload complete — disconnect USB');
    ui.confirm.checked = false;
    log('Finished. Disconnect USB before reconnecting batteries.');
  } catch (error) {
    showError(error);
    if (programmer) await programmer.close();
    setConnected(false, 'Disconnected — re-enter bootloader mode');
  } finally {
    flashing = false;
    ui.stop.classList.add('hidden');
    ui.connect.disabled = false;
    updateFlashButton();
  }
}

ui.connect.addEventListener('click', connect);
ui.flash.addEventListener('click', flash);
ui.stop.addEventListener('click', () => {
  if (!programmer || !flashing) return;
  programmer.requestStop();
  ui.stop.disabled = true;
  ui.progressText.textContent = 'Stopping after the current USB response…';
  log('Stop requested; no further flash pages will be sent.');
});
ui.confirm.addEventListener('change', updateFlashButton);
ui.clearLog.addEventListener('click', () => { ui.log.textContent = 'Activity cleared.'; });

function handleDisconnect(event) {
  if (!programmer || event.device !== programmer.device) return;
  setConnected(false, 'USB disconnected');
  if (flashing) log('USB disconnected during flashing. Re-enter bootloader mode before retrying.');
}

if (!('hid' in navigator)) {
  setSupportError('This browser does not support WebHID. Use desktop Chrome or Edge over localhost or HTTPS.');
  ui.connect.disabled = true;
} else if (!window.isSecureContext) {
  setSupportError('WebHID requires a secure context. Serve this directory from localhost or HTTPS; do not open it as a file.');
  ui.connect.disabled = true;
} else {
  navigator.hid.addEventListener('disconnect', handleDisconnect);
  firmware().catch(showError);
}
