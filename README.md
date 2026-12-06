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
- **Har tab par control bar:** recording ke dauran jis tab par bhi jayein, neeche ek chhoti bar aati hai: timer (kitne minute record hue), Pause/Resume, **Restart**, Stop, pen tools aur zoom. Bar ko drag karke kahin bhi rakh sakte hain, **⌄** se chhupa sakte hain (`Alt+B` se wapas). Toolbar icon par **REC** badge.
- **Restart:** galti ho jaye to bar ka ↻ (do dafa click), page ka "Restart" button, ya `Alt+R` do dafa – wahi screen/tab dobara chune baghair recording zero se shuru.
- **Shortcuts:** `Alt+S` start/stop, `Alt+P` pause/resume, `Alt+R` (2×) restart, `Alt+B` bar hide/show, `Alt+H` pen, `Alt+M` zoom (badalne ke liye: `chrome://extensions/shortcuts`)
  - "Specific tab" mode mein `Alt+S` usi tab ko foran record karta hai jis par aap hain (picker nahi aata)
  - "Entire screen" / "Window" mode mein `Alt+S` Chrome ka picker kholta hai
  - "Entire screen" record karte waqt recorder page par live preview band rehta hai, taa ke screen apne andar aaina na bane (mirror effect / atki hui screen)
- **Mouse effects:** cursor ke gird peela highlight aur har click par ripple (left = neela, right = laal)
- **Zoom:** `Alt+M` ya bar ka 🔍 – jis hisse par zoom karna ho us par box banayein (ya sirf click = 2×). Wapas: `Alt+M` ya `Esc`
- **Pen / highlight:** pen, highlighter, box, arrow – 4 rang, `Ctrl+Z` undo, `C` clear, `Esc` band
- **Editor (save se pehle):** recording rukte hi editor khulta hai
  - **Speed:** 0.5× se 3× tak (awaaz ki pitch theek rehti hai, "chipmunk" awaaz nahi banti)
  - **Cut:** jahan se kaatna ho wahan "✂ Cut here", phir us hisse par click kar ke "🗑 Remove part" – woh hissa video se nikal jata hai. Undo / Reset bhi hai
  - Timeline par upar tasveerein aur neeche **awaaz ki lehrein (waveform)**: hara = bol rahe hain, grey = khamoshi – is se nazar aata hai ke kahan nahi bole aur kya kaatna hai
  - **⛶ Full screen** button (ya `F` / video par double-click) se editor poori screen par – video bari, timeline bhi saath
  - Preview mein kata hua hissa skip hota hai aur chuni hui speed par chalta hai, taa ke save se pehle dekh lein
  - "Save edited video" se nayi file banti hai (export mein taqreeban utna waqt lagta hai jitni lambi final video hai – tab khula rakhein)
  - "Not saved yet" list mein har recording par "✂ Edit" button bhi hai. Editor nahi chahiye to Save section mein "After recording: Save right away" chun lein
  - Keys: Space play/pause, S cut, Delete remove, Ctrl+Z undo, ← → aage/peeche, F full screen
- **Video kabhi zaya nahi hoti:** recording har second seedha asli file mein likhi jati hai (koi aarzi file nahi). Recording ke dauran tab band ho jaye, Chrome crash ho ya PC band ho jaye – us waqt tak ki video bachi rehti hai. Recorder page khud dobara khul jata hai aur video "Not saved yet" list mein **recovered** ke saath milti hai.
- **Band karne se pehle poochta hai:** recording ya editing ke dauran recorder tab band karein to Chrome "Leave site?" pooch leta hai.
- **Lambi recordings:** 20+ minute ki recordings test ki gayi hain (22 min par bhi page tez, Pause/Resume theek). Agar kabhi recorder atak jaye to page khud bata deta hai, aur Stop se tab tak ki video mehfooz rehti hai. Editor ki awaaz wali lehrein recording ke dauran hi ban jati hain, is liye lambi video par bhi editor foran khulta hai.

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

## Note

- Control bar, drawing, zoom aur mouse effects web page ke upar bante hain, is liye yeh recording mein nazar aate hain (yahi maqsad hai). Ye `chrome://` pages, Chrome Web Store aur PDF viewer par kaam nahi karte.
- "Entire screen" recording mein ye effects sirf Chrome ke andar wale pages par aate hain, dusri apps par nahi.
- Extension install/update/reload karne ke baad pehle se khule tabs mein control bar khud theek ho jati hai (recording start hote hi har tab mein dobara lagti hai). Phir bhi kisi tab mein na aaye to us tab ko ek dafa refresh kar lein.
- Bar chhupa di ho to `Alt+B` se wapas aati hai, aur har nayi recording par khud dikhai deti hai.

## Behtareen awaaz ke liye tips

- Mic munh ke qareeb rakhein (10–20 cm). Jitna qareeb mic, utni saaf awaaz – AI ko kam kaam karna padta hai.
- Dynamic / headset mic traffic wali jagah par condenser mic se behtar hai.
- Speakers ki bajaye headphones use karein; tab "Echo cancel" band rakhein (awaaz zyada natural rehti hai).
- Laptop ka khud ka "noise cancellation" (Windows/Realtek/NVIDIA) bhi ON ho to "Also use Chrome's own noise filter" band rakhein, double filtering se awaaz patli ho sakti hai.

## Technical notes

- Manifest V3. Permissions: downloads, storage, scripting, tabCapture, desktopCapture, activeTab, aur sab sites (overlay ke liye). Koi server nahi, sab kuch aap ke computer par process hota hai.
- Noise suppression: [`@sapphi-red/web-noise-suppressor`](https://github.com/sapphi-red/web-noise-suppressor) (MIT) – GTCRN aur RNNoise WASM, `vendor/` mein.
- MP4 audio: Chrome jahan AAC support kare wahan AAC, warna Opus (256 kbps).
- Chrome 116+ chahiye.
