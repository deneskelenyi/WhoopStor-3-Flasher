# WhoopStor 3 Flasher

An unofficial, fully static WebHID firmware flasher for the **VIFLY WhoopStor 3**. It uploads the extracted **v1.20B-20261207** firmware directly from desktop Chrome or Edge—without Windows, a native helper, drivers, a backend, or a build step.

**[Open the hosted flasher](https://denes.kelenyi.com/experiments/whoopstor3flasher/) · [Project overview](https://denes.kelenyi.com/projects/whoopstor-3-flasher/)**

> **Use at your own risk.** Flashing erases the existing application. This project is not affiliated with or endorsed by VIFLY. A failed application write normally requires re-entering USB Writer mode and reflashing; recovery is likely, but not guaranteed.

## Features

- Runs entirely in the browser using WebHID.
- Bundles the original encrypted transfer image; no firmware decryption is performed.
- Verifies the firmware size and SHA-256 before any erase command.
- Identifies the MCU as **STC8H8K64U**, chip ID **0xF784**, before erasing.
- Validates setup, preparation, erase, and write acknowledgments.
- Writes 128-byte pages with the encrypted-image command flags.
- Leaves hardware option bytes untouched.
- Reports progress through all **372 pages** and supports stopping between USB exchanges.
- Successfully tested on a physical WhoopStor 3 with the bundled image.

## Requirements

- A VIFLY WhoopStor 3.
- Desktop **Google Chrome or Microsoft Edge** with WebHID support.
- A USB data cable.
- An **HTTPS** hosted copy, or `localhost` for local use. Safari, Firefox, and `file://` URLs are not supported.

## Flash firmware

1. Disconnect batteries and every other connection from the WhoopStor.
2. Open the [hosted flasher](https://denes.kelenyi.com/experiments/whoopstor3flasher/).
3. Hold both WhoopStor buttons while connecting USB to the computer. Release both buttons after the device is recognized.
4. Click **Connect with WebHID** and select **STC USB Writer** (some systems may call it **USB-ISP**). Its USB IDs are `34bf:1001`.
5. Confirm that the page says **HID open**. Connecting only opens HID; no bootloader command is sent yet.
6. Check the confirmation box and click **Flash v1.20B**.
7. Keep USB connected while the page identifies the MCU, erases the application, and writes all 372 pages.
8. After completion, disconnect USB before reconnecting batteries or other devices.

A successful upload means the bootloader acknowledged every page. The flasher does not read the application back for verification.

## If something goes wrong

- **Before erase:** no application data has been changed. Close the HID device, re-enter USB Writer mode, and retry.
- **During or after erase:** disconnect everything, re-enter USB Writer mode, and flash again with this page or VIFLY's official updater.
- **Stop button:** stops after the current USB response. A write that has already started must still be completed by reflashing.
- If the browser loses the device, do not repeatedly flash without re-entering USB Writer mode.

## Firmware provenance

The bundled file is:

```text
firmware/whoopstor3-v1.20b-encrypted.bin
Size:    47,508 bytes
SHA-256: b833846696b72b77fede4887ad9db5b972ce4f76f09711965ec154b853d0e7b8
```

It was extracted from VIFLY's official `whoopstor120.exe`, available from the [VIFLY download center](https://viflydrone.com/pages/download-center). The outer updater container was decoded only to extract the application record. The application itself remains encrypted and is decrypted by the STC bootloader on the device. The web flasher refuses an image whose size or hash differs from the manifest.

VIFLY and WhoopStor names and firmware belong to their respective owner.

## Protocol summary

The independent implementation in `stc-protocol.js` uses:

- WebHID with VID `0x34bf`, PID `0x1001`, report ID `0`, and 64-byte reports.
- Identification `0x00`, setup `0x01`, preparation `0x05`, erase `0x03`, and exit `0xff`.
- `0xb2` for the first encrypted write and `0x92` for continuation pages at low addresses.
- 128-byte pages, with the final image padded to a 512-byte boundary using `0xff`.
- Strict packet checksum, terminator, chip-ID, and acknowledgment validation.
- No `0x04` hardware-option command.

Protocol behavior was cross-checked against public STC tools and [WhoopstorMac](https://github.com/TomElpunkt/WhoopstorMac). This project has its own UI and implementation; no source code from that repository is included.

## Run locally

Clone the repository and serve its root with any static HTTP server:

```bash
git clone https://github.com/deneskelenyi/WhoopStor-3-Flasher.git
cd WhoopStor-3-Flasher
python3 -m http.server 8765 --bind 127.0.0.1
```

Open <http://127.0.0.1:8765/>. No dependencies are installed and no code runs on the server beyond serving static files.

## Deploy

Publish the complete repository on any static HTTPS host. The [project overview](https://denes.kelenyi.com/projects/whoopstor-3-flasher/) links to the independently hosted [live flasher](https://denes.kelenyi.com/experiments/whoopstor3flasher/). Keep the firmware file and JavaScript module paths unchanged.

## Privacy

There is no analytics, tracking, account, cloud API, or remote firmware upload. The browser reads the firmware from the same static site and communicates directly with the USB device after you grant permission.
