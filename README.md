# Screenrr – Clear Screen Recorder (Chrome extension)

Ek Chrome extension jo **screen / specific tab / window** ko **apne chune hue mic** ke saath record karti hai,
aur recording ke **dauran hi** awaaz se traffic, horn, fan ka noise AI se saaf kar deti hai – baad mein editing ki zaroorat nahi.

## Features

- **Kya record karna hai:** Specific tab, Entire screen, ya ek Window
- **Tab / computer ki awaaz** bhi record (volume control ke saath)
- **Mic selection:** jo mic chahein chunein (USB, headset, laptop mic)
- **AI noise removal (live):**
  - **AI Max (GTCRN)** – traffic, horn, fan, crowd jaisi tez aur badalti noise ke liye (default)
  - **AI Light (RNNoise)** – kam CPU wale laptops ke liye
- **Voice chain:** 85 Hz rumble cut → AI denoise → noise gate → clarity EQ → compressor (awaaz barabar) → limiter (clipping nahi)
- **Mic test (5 s)** aur **Listen live** (headphones ke saath) – record se pehle check kar lein
- **Video quality:** Native / 4K / 2K / 1080p / 720p, 30 ya 60 fps, High / Ultra bitrate, "Sharp text" ya "Motion" mode
- **Format:** MP4 (H.264) – na chale to WebM (VP9)
- **Save:** har dafa "Save As" dialog (folder aur naam khud chunein), ya ek fixed folder chun lein
- **Safe:** recording seedha disk par likhi jaati hai (RAM nahi bharti, lambi recordings theek). Agar save cancel ho jaye ya tab band ho jaye, recording "Recordings not saved yet" list mein mehfooz rehti hai.

## Install (Developer mode)

1. Ye repo download karein (Code → Download ZIP) aur unzip karein
2. Chrome mein `chrome://extensions` kholein
3. Upar right se **Developer mode** ON karein
4. **Load unpacked** dabayein aur `screenrr` folder chunein
5. Toolbar mein Screenrr icon pin karein, click karein – recorder page khul jayega

## Istemaal

1. Mic allow karein, apna mic chunein, **Test mic** se sunein
2. Traffic zyada ho to **AI Max** rakhein; "Gate level" ko itna rakhein ke bolte waqt meter is line se upar jaye aur chup rehne par neeche
3. **Specific tab / Entire screen / Window** chunein → **Start recording**
4. Chrome ke picker mein tab/screen chunein (awaaz chahiye to **"Share tab audio" / "Share system audio"** ON rakhein)
5. **Stop** → Save dialog mein jagah aur naam chunein

## Behtareen awaaz ke liye tips

- Mic munh ke qareeb rakhein (10–20 cm). Jitna qareeb mic, utni saaf awaaz – AI ko kam kaam karna padta hai.
- Dynamic / headset mic traffic wali jagah par condenser mic se behtar hai.
- Speakers ki bajaye headphones use karein; tab "Echo cancel" band rakhein (awaaz zyada natural rehti hai).
- Laptop ka khud ka "noise cancellation" (Windows/Realtek/NVIDIA) bhi ON ho to "Also use Chrome's own noise filter" band rakhein, double filtering se awaaz patli ho sakti hai.

## Technical notes

- Manifest V3, sirf `downloads` permission. Koi server nahi, sab kuch aap ke computer par process hota hai.
- Noise suppression: [`@sapphi-red/web-noise-suppressor`](https://github.com/sapphi-red/web-noise-suppressor) (MIT) – GTCRN aur RNNoise WASM, `vendor/` mein.
- MP4 audio: Chrome jahan AAC support kare wahan AAC, warna Opus (256 kbps).
- Chrome 116+ chahiye.
