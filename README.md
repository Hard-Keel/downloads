# downloads
Free downloads of Hard Keel apps. https://hardkeel.com

## Release checks

The `checks` folder holds the tests Hard Keel runs against the installers published here. They test the files people download, on clean Windows machines, and they are open to review.

- **Signed update files.** Every six hours, each update file is read from its fixed address. Its fields and both signatures (Ed25519 and ML-DSA-65) are checked against Hard Keel's release keys, and the installer it names is downloaded and compared with the signed size and SHA-256.
- **Install, update, uninstall.** Each app is installed silently for the whole computer. The run checks the program, its entry in Installed apps, and the system update task with who may change it. The app is opened and walked page by page, with a picture of each. The previous release is then installed and has to reach the current one through the signed update file with nobody pressing anything. Each uninstall is compared with a record of the machine taken beforehand.
- **Report.** Every run ends in one report: pass or fail per app, every step, every picture.

Results are under this repository's Actions tab. The checks publish nothing, sign nothing and use no secret.

Source available under the PolyForm Shield License 1.0.0 (`checks/LICENSE.md`). Copyright 2026 Hard Keel.
