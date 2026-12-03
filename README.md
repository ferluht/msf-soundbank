# MSF SoundBank programmer

Browser-based programmer for the WT588-based MSF SoundBank card. Drop in audio files, assign them to keys on the board, and build a firmware `.bin`. It runs entirely in your browser, so nothing is uploaded.

**Live: https://ferluht.github.io/msf-soundbank/**

![SoundBank programmer](screenshot.png)

## Usage

- Drop audio files (WAV, MP3, AAC/M4A, MP4, OGG, FLAC, or anything your browser can decode) onto the page or use **Add files…**.
- Drop a sound on a key of the board, or on an address in the list. Click a key (or press A W S E D F…) to preview it.
- Use the clock and volume knobs to preview playback speed and level.
- **Save project…** and **Open project…** keep your work. **Load .bin…** reads an existing firmware.
- **Build firmware (.bin)** produces the image to flash. Capacity is 4 MB and 510 phrases.

This repository contains only the built site: one self-contained `index.html` (also works opened straight from disk, no server).
