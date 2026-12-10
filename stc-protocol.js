export const STC_VID = 0x34bf;
export const STC_PID = 0x1001;
export const WHOOPSTOR_CHIP_ID = 0xf784;
export const WHOOPSTOR_FLASH_SIZE = 65024;

export const FIRMWARE_MANIFEST = Object.freeze({
  name: 'WhoopStor 3',
  version: 'v1.20B-20261207',
  url: new URL('./firmware/whoopstor3-v1.20b-encrypted.bin', import.meta.url),
  size: 47508,
  sha256: 'b833846696b72b77fede4887ad9db5b972ce4f76f09711965ec154b853d0e7b8',
  encrypted: true,
});

const HID_REPORT_SIZE = 64;
const PAGE_SIZE = 128;
const PREFIX = 0x46;
const SUFFIX = 0x16;
const TX_CODE = 0x6a;
const RX_CODE = 0x68;
const BREAK = 0x5a;

const CMD_INIT = 0x00;
const CMD_BAUD_SET = 0x01;
const CMD_ERASE = 0x03;
const CMD_BAUD_CHECK = 0x05;
const CMD_WRITE = 0x22;
const CMD_ENCRYPTED = 0x80;
const CMD_FIRST_BLOCK = 0x20;
const CMD_LOW_ADDRESS = 0x10;
const CMD_EXIT = 0xff;

function asBytes(data) {
  return data instanceof Uint8Array ? data : new Uint8Array(data);
}

function bigEndian16(value) {
  return [(value >> 8) & 0xff, value & 0xff];
}

function hex(value, width = 4) {
  return `0x${value.toString(16).padStart(width, '0')}`;
}

export function encodePacket(payload) {
  payload = asBytes(payload);
  const size = payload.length + 6;
  const packet = new Uint8Array(size + 2);
  packet.set([PREFIX, PREFIX ^ 0xff, TX_CODE, ...bigEndian16(size)], 0);
  packet.set(payload, 5);

  let checksum = TX_CODE + (size >> 8) + (size & 0xff);
  for (const byte of payload) checksum += byte;
  packet.set(bigEndian16(checksum & 0xffff), 5 + payload.length);
  packet[packet.length - 1] = SUFFIX;
  return packet;
}

export function decodePacket(report) {
  const bytes = asBytes(report);
  if (bytes.length !== HID_REPORT_SIZE) {
    throw new Error(`Expected a ${HID_REPORT_SIZE}-byte HID report, got ${bytes.length} bytes.`);
  }
  if (bytes[0] !== PREFIX || bytes[1] !== (PREFIX ^ 0xff) || bytes[2] !== RX_CODE) {
    throw new Error('The bootloader returned an invalid packet header.');
  }

  const size = (bytes[3] << 8) | bytes[4];
  if (size < 7 || size + 2 > bytes.length) {
    throw new Error('The bootloader returned an invalid packet length.');
  }

  const payload = bytes.slice(5, size - 1);
  const expected = (bytes[size - 1] << 8) | bytes[size];
  let checksum = RX_CODE + (size >> 8) + (size & 0xff);
  for (const byte of payload) checksum += byte;
  if ((checksum & 0xffff) !== expected || bytes[size + 1] !== SUFFIX) {
    throw new Error('The bootloader returned an invalid packet checksum.');
  }
  return payload;
}

export function createWritePayload(command, address, page, extendedAddress = false) {
  if (page.length !== PAGE_SIZE) throw new Error('A flash page must contain exactly 128 bytes.');
  const payload = new Uint8Array(PAGE_SIZE + 5);
  const addressMarker = extendedAddress
    ? [(address >>> 24) & 0xff, (address >>> 16) & 0xff]
    : [BREAK, BREAK ^ 0xff];
  payload.set([command, ...bigEndian16(address), ...addressMarker], 0);
  payload.set(page, 5);
  return payload;
}

export function firmwareDigest(bytes) {
  return crypto.subtle.digest('SHA-256', bytes);
}

export async function loadFirmware(fetchImpl = globalThis.fetch) {
  const response = await fetchImpl(FIRMWARE_MANIFEST.url);
  if (!response.ok) throw new Error(`Could not load the bundled firmware (${response.status}).`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.length !== FIRMWARE_MANIFEST.size) {
    throw new Error(`Firmware size mismatch: expected ${FIRMWARE_MANIFEST.size}, got ${bytes.length}.`);
  }

  const digest = new Uint8Array(await firmwareDigest(bytes));
  const actual = Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('');
  if (actual !== FIRMWARE_MANIFEST.sha256) {
    throw new Error('Firmware SHA-256 mismatch. The bundled image will not be flashed.');
  }
  return bytes;
}

export class StcProgrammer {
  constructor(device, { onProgress = () => {}, onLog = () => {}, bus = navigator.hid } = {}) {
    this.device = device;
    this.bus = bus;
    this.onProgress = onProgress;
    this.onLog = onLog;
    this.reports = [];
    this.waiter = null;
    this.stopRequested = false;
    this.closed = false;
    this.info = null;

    this.handleInput = (event) => {
      const bytes = new Uint8Array(event.data.buffer, event.data.byteOffset, event.data.byteLength);
      if (this.waiter) {
        const waiter = this.waiter;
        this.waiter = null;
        clearTimeout(waiter.timer);
        waiter.resolve(bytes);
      } else {
        this.reports.push(bytes);
      }
    };

    this.handleDisconnect = (event) => {
      if (event.device !== this.device) return;
      this.onLog('Browser reported a USB disconnect.');
      this.closed = true;
      this.rejectWaiter(new Error('The USB device disconnected.'));
    };
  }

  attach() {
    this.device.addEventListener('inputreport', this.handleInput);
    this.bus.addEventListener('disconnect', this.handleDisconnect);
  }

  detach() {
    this.device.removeEventListener('inputreport', this.handleInput);
    this.bus.removeEventListener('disconnect', this.handleDisconnect);
    this.rejectWaiter(new Error('The USB connection was closed.'));
  }

  rejectWaiter(error) {
    if (!this.waiter) return;
    const waiter = this.waiter;
    this.waiter = null;
    clearTimeout(waiter.timer);
    waiter.reject(error);
  }

  async transmit(payload) {
    if (this.closed || !this.device.opened) throw new Error('The USB device is not open.');
    const packet = encodePacket(payload);
    const paddedLength = Math.ceil(packet.length / HID_REPORT_SIZE) * HID_REPORT_SIZE;
    const padded = new Uint8Array(paddedLength);
    padded.set(packet);
    for (let offset = 0; offset < padded.length; offset += HID_REPORT_SIZE) {
      await this.device.sendReport(0, padded.slice(offset, offset + HID_REPORT_SIZE));
    }
  }

  async receive(timeout = 3000) {
    if (this.reports.length) return decodePacket(this.reports.shift());
    if (this.closed) throw new Error('The USB device disconnected.');

    const report = await new Promise((resolve, reject) => {
      this.waiter = { resolve, reject, timer: null };
      this.waiter.timer = setTimeout(() => {
        if (this.waiter?.reject === reject) this.waiter = null;
        reject(new Error(`No bootloader response within ${timeout} ms.`));
      }, timeout);
    });
    return decodePacket(report);
  }

  async exchange(payload, timeout) {
    this.reports.length = 0;
    await this.transmit(payload);
    return this.receive(timeout);
  }

  async connect() {
    this.attach();
    try {
      this.onLog('Sending identification request (0x00).');
      const reply = await this.exchange([CMD_INIT], 3000);
      if (reply.length < 23 || reply[0] !== CMD_INIT) {
        throw new Error('The MCU returned an invalid identification packet.');
      }
      const chipId = (reply[20] << 8) | reply[21];
      if (chipId !== WHOOPSTOR_CHIP_ID) {
        throw new Error(`Wrong MCU: expected STC8H8K64U (${hex(WHOOPSTOR_CHIP_ID)}), got ${hex(chipId)}. Nothing was erased.`);
      }

      this.info = {
        chipId,
        chipName: 'STC8H8K64U',
        version: `${reply[17] >> 4}.${reply[17] & 0x0f}.${reply[22] & 0x0f}${String.fromCharCode(reply[18])}`,
        versionByte: reply[17],
        minorByte: reply[22],
        flashSizeByte: reply[16],
        frequency: reply[1] === 0xff && reply[2] === 0xff && reply[3] === 0xff && reply[4] === 0xff
          ? null
          : (((reply[1] * 0x1000000) + (reply[2] << 16) + (reply[3] << 8) + reply[4]) >>> 0),
      };

      this.onLog('Chip ID matched; sending setup (0x01).');
      const setup = await this.exchange([CMD_BAUD_SET, 0, 0, 0, 0, 0, 0, 0x80]);
      if (setup.length !== 1 || setup[0] !== CMD_BAUD_SET) {
        throw new Error('The bootloader rejected setup. Nothing was erased.');
      }
      this.onLog('Setup accepted; sending prepare request (0x05).');
      const prepared = await this.exchange([CMD_BAUD_CHECK, 0, 0, BREAK, BREAK ^ 0xff]);
      if (prepared.length === 2 && (prepared[0] === 0x0e || prepared[0] === 0x0f)) {
        throw new Error('The MCU requires a download password. Nothing was erased.');
      }
      if (prepared.length !== 1 || prepared[0] !== CMD_BAUD_CHECK) {
        throw new Error('The bootloader rejected preparation. Nothing was erased.');
      }
      this.onLog(`Connected to ${this.info.chipName} ${this.info.version}.`);
      return this.info;
    } catch (error) {
      await this.close();
      throw error;
    }
  }

  requestStop() {
    this.stopRequested = true;
  }

  checkStopped() {
    if (this.stopRequested) throw new Error('Flashing stopped. Re-enter bootloader mode before trying again.');
  }

  async flash(firmware) {
    if (!this.info || this.closed || !this.device.opened) throw new Error('Open WebHID and identify the MCU first.');
    if (firmware.length === 0 || firmware.length > WHOOPSTOR_FLASH_SIZE) {
      throw new Error('The firmware does not fit the STC8H8K64U application area.');
    }

    this.stopRequested = false;
    const imageSize = Math.ceil(firmware.length / 512) * 512;
    const pageCount = imageSize / PAGE_SIZE;
    const { versionByte, minorByte, flashSizeByte } = this.info;
    const legacy = versionByte < 0x73 ||
      (versionByte === 0x73 && minorByte < 0x0d) ||
      (versionByte === 0x74 && minorByte < 3);
    const base = legacy ? WHOOPSTOR_FLASH_SIZE : (flashSizeByte & 0xfe) * 256;
    const erase = [CMD_ERASE, 0, 0, BREAK, BREAK ^ 0xff];
    if (base < imageSize) erase[1] = ((imageSize - base) + 0x1ff) >> 9;
    const eraseTimeout = (((WHOOPSTOR_FLASH_SIZE + 0x1ff) >> 9) + erase[1]) * 10 + 5000;

    this.onProgress({ phase: 'erase', completed: 0, total: pageCount });
    this.onLog('Erasing the application area. Do not disconnect USB.');
    const erased = await this.exchange(erase, eraseTimeout);
    if (erased.length !== 8 || erased[0] !== CMD_ERASE) {
      throw new Error('The bootloader did not return a valid erase acknowledgment.');
    }
    const uid = Array.from(erased.slice(1), (byte) => byte.toString(16).padStart(2, '0')).join('').toUpperCase();
    this.onLog(`Erase accepted. MCU UID: ${uid}.`);
    this.checkStopped();

    for (let index = 0; index < pageCount; index++) {
      this.checkStopped();
      const offset = index * PAGE_SIZE;
      const page = new Uint8Array(PAGE_SIZE).fill(0xff);
      page.set(firmware.subarray(offset, Math.min(offset + PAGE_SIZE, firmware.length)));
      if (!page.every((byte) => byte === 0xff)) {
        let command = CMD_WRITE;
        if (FIRMWARE_MANIFEST.encrypted) command |= CMD_ENCRYPTED;
        if (offset === 0) command |= CMD_FIRST_BLOCK;
        else command &= ~CMD_FIRST_BLOCK;
        if (offset < 0x10000) command |= CMD_LOW_ADDRESS;
        const extendedAddress = versionByte >= 0x75;
        const reply = await this.exchange(createWritePayload(command, offset, page, extendedAddress));
        if (reply.length !== 2 || reply[0] !== (command & 0x0f) || reply[1] !== 0x54) {
          throw new Error(`Write rejected at address ${hex(offset)}. Re-enter bootloader mode and reflash.`);
        }
      }
      this.onProgress({ phase: 'write', completed: index + 1, total: pageCount });
      if ((index + 1) % 32 === 0 || index + 1 === pageCount) {
        this.onLog(`Bootloader accepted ${index + 1}/${pageCount} pages.`);
      }
    }

    this.onProgress({ phase: 'complete', completed: pageCount, total: pageCount });
    this.onLog('All encrypted firmware pages were accepted by the bootloader.');
  }

  async finish() {
    try {
      if (!this.closed && this.device.opened) await this.transmit([CMD_EXIT]);
    } catch {
      this.onLog('The device reset while leaving bootloader mode.');
    } finally {
      await this.close();
    }
  }

  async close() {
    this.detach();
    try {
      if (this.device.opened) await this.device.close();
    } finally {
      this.closed = true;
    }
  }
}
