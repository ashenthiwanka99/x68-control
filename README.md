# X68 Control

An offline, gaming-focused replacement for the Attack Shark driver, for the **Attack Shark X68 HE** magnetic keyboard.

It runs entirely on your own PC. Nothing is sent anywhere, there is no account, and it never touches the keyboard's firmware.

> Unofficial project. Not made by, endorsed by or affiliated with Attack Shark. Use it at your own risk.

<img src="static/icon-256.png" width="96" alt="X68 Control icon">

## What it does

- **Gaming setups.** Set each key's press point and Rapid Trigger, add last-key-wins pairs, set the polling rate, and save it all as a setup per game.
- **Automatic switching.** Lists your Steam and Epic games (or add any program) and puts a game's setup on the keyboard when the game comes to the front, then your everyday setup when you leave. The keyboard flashes green when the setup changes.
- **Setup extras.** Lock the Windows key per game, give a setup its own lighting, and go back to earlier versions of a setup.
- **Macros.** Record keys and mouse buttons, or type text and have it turned into a macro. Put a macro on a key or an Fn combination, in every setup or only in the games you choose.
- **Key test.** Live travel for every key, double-press detection, and resting sensor wobble.
- **Typing check.** Type a line and press your game keys for 40 seconds. The app lists every key that typed twice and fixes it one step at a time; run the check again until it is clean.
- **Problem keys.** Keys with unsafe settings get a red dot, an explanation on hover, and a one-click fix.
- **Fix it.** One button watches every key at rest for 3 seconds, repairs the setup on the keyboard and every saved setup, then offers the typing check.
- **Key remapping**, **lighting** (built-in effects and per-key colours), **backups**, and **export / import** of everything in one file.
- **Health check.** At every start and setup change the app checks each key's press point, release point and Rapid Trigger settings and repairs values that would make keys repeat or fire twice.
- **Tray icon and its own window.** Starts with Windows if you want it to.

## Requirements

- Windows 10 or 11
- An Attack Shark X68 HE connected **with its cable, in wired mode** (USB ID `3151:502D`)
- [Python](https://www.python.org/downloads/) 3.10 or newer. Tick **Add python.exe to PATH** in the installer.
- Microsoft Edge (already part of Windows) for the app window. Without it the app opens in your default browser.

Tested on firmware **V303**. Other firmware versions, and other Attack Shark models, are untested and may not work.

## Install

1. Download this repository: **Code → Download ZIP**, then unzip it. Or clone it:

   ```
   git clone https://github.com/ashenthiwanka99/x68-control.git
   ```

2. Open a terminal in the folder and install the three libraries it needs:

   ```
   pip install -r requirements.txt
   ```

3. **Close the Attack Shark driver** and its web driver tab if they are open. Two programs writing to the keyboard at once garble its settings.

4. Start the app by double-clicking **`Start X68 Control.bat`**.

The app opens in its own window and puts an icon in the tray near the clock. Starting it again while it is running only brings the window up.

On its very first start the app saves a backup called **First start of this app**. You can restore it at any time from **Settings**.

### Start with Windows

On the **Gaming** screen, in **Your games**, switch on **Start with Windows, hidden**. The app then starts in the tray at sign-in so automatic switching works without opening the window.

## Using it

| Screen | What it is for |
|---|---|
| **Gaming** | Pick a setup, select keys on the keyboard (click or drag), set press point and Rapid Trigger, add last-key-wins pairs, set polling rate, link setups to games |
| **Key test** | See live key travel, find double presses and wobbling sensors, run the typing check |
| **Keys** | Change what a key does, on the normal layer or with Fn held |
| **Macros** | Record, name, edit and delete macros; choose the key and the games each one works in |
| **Lighting** | Effects, brightness, speed, per-key colours |
| **Settings** | Backups, health check, export and import, factory reset, keyboard profile |

Changes made while one of your own setups is active are saved into that setup automatically. The four built-in setups cannot be changed; edit one and save it under a new name to make it yours.

## Safety notes

- The app only reads and writes the keyboard's **settings** over USB HID. It contains no firmware-update code.
- Hall-effect sensors drift a little at rest. A release point too close to the top, or a Rapid Trigger sensitivity smaller than a key's wobble, makes keys repeat or fire by themselves. The app guards against both and marks problem keys.
- A key's reading also jumps for a moment while it moves. With less than about 1.1 mm between the press and release points, a fast press can let go and press again, so one tap types two letters (8 in 90 taps at 8000 Hz on a tested board, none in 133 with a 1.1 mm gap). The app keeps that gap wherever the press point leaves room for it.
- Rapid Trigger has the same problem at fine settings. On the tested board, 0.50 to 0.75 mm sensitivity with a 1.0 mm press point made Q, 1, 2 and Ctrl fire two or three times per press. With 1.05 mm sensitivity and a 1.5 mm press point, 2 presses in 50 still fired twice. So the app keeps Rapid Trigger sensitivity at 1.05 mm or more and its press point at 1.5 mm or deeper, and the built-in Shooter setups use it on W A S D only. The typing check finds keys that still misfire.
- **Factory reset** is implemented but has not been tested. A backup is saved first. Treat it as a last resort.
- Run only **one** program that talks to the keyboard at a time.
- If something goes wrong, restore **First start of this app** from **Settings → Backups**.

## Your data

The app keeps your setups, macro names, game list and backups as plain JSON files next to `server.py` (`games.json`, `macros.json`, `auto.json`, `opts.json`, `history.json`, `backups/`). They are listed in `.gitignore` and are never uploaded.

## How it works

`server.py` is a small local web server (Python standard library) bound to `127.0.0.1:6868`. It talks to the keyboard's vendor HID interface with [hidapi](https://github.com/trezor/cython-hidapi) and serves the screens in `static/` (plain HTML, CSS and JavaScript, no build step). The server listens on the local machine only, and refuses changes sent from any other web page.

The HID protocol was worked out by observing the keyboard's own replies. Notes on the commands are in the comments at the top of the functions in `server.py`.

## Troubleshooting

- **"Keyboard not connected"**: use the cable and wired mode, and close the Attack Shark driver.
- **"The keyboard gave mixed-up answers"**: another program is talking to the keyboard, or it was busy. Close other keyboard software and try again. Nothing was changed.
- **Keys repeat letters**: open **Settings → Keyboard health → Check now**.
- **The window does not open**: go to `http://127.0.0.1:6868/` in any browser.
- **Stop the app**: right-click the tray icon and choose **Quit**.

## Licence

The code is released under the [MIT Licence](LICENSE).

The bundled fonts, Inter and Public Sans, are licensed under the SIL Open Font License 1.1. See [`static/fonts/OFL.txt`](static/fonts/OFL.txt).
