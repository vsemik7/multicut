<p align="center"><img src="docs/img/logo.png" width="128" alt="Multicut"></p>

<h1 align="center">Multicut</h1>

<p align="center">
  <b>Auto multicam editing by voice for Adobe Premiere Pro.</b><br>
  Free, open source alternative to AutoPod.<br><br>
  <a href="https://github.com/vsemik7/multicut/releases/latest"><b>Download for Mac</b></a> ·
  <a href="https://vsemik7.github.io/multicut/">Website</a> ·
  <a href="https://t.me/v_semik">Telegram</a> ·
  <a href="#русский">Русский</a>
</p>

<p align="center"><img src="docs/img/demo_en.gif" width="380" alt="Multicut demo"></p>

## What it does

Multicut listens to every lav mic on your Premiere timeline and switches to the camera of whoever is speaking. Made for podcasts, talk shows and fast-paced entertainment edits.

- **Works with your timeline as it is.** Pick any audio track for each speaker and any video track for each camera. No prep, no reordering.
- **Several people per camera.** Tick who each camera shows. When people talk over each other, Multicut goes to the shot that has them all.
- **Three tempos.** *Fast* (dynamic cutting, reacts to everything), *Moderate* (talk show), *Slow* (podcast). Fine-tune any of them under *Manual settings*.
- **Reactions.** Laughs, gasps and short outbursts get a quick cutaway to whoever reacted.
- **Disable or delete.** Unused pieces are disabled or removed. Cuts are written to a copy of your sequence, the original stays untouched.
- **Presets.** Save the speaker and camera layout of your show and load it in one click.
- **Fast.** A 51-minute episode with 6 mics and 3 cameras: about 5 minutes from click to finished cut, 1000+ edits. Audio analysis is cached.
- English and Russian interface in Premiere's own look.

## How to use

1. **Speakers** — choose each lav mic track and type a name.
2. **Cameras** — choose each camera track and tick who is in the shot.
3. **Tempo** — Fast, Moderate or Slow, plus manual settings if you want.
4. **Cut** — press *Build cut* and wait for the new sequence.

If something goes wrong, press **Activity** in the panel and attach a screenshot to an [issue](https://github.com/vsemik7/multicut/issues) or send it on [Telegram](https://t.me/v_semik).

## Install

Requirements: macOS (Apple silicon or Intel), Premiere Pro 2022 or newer.

1. Quit Premiere Pro and download `Multicut-x.y.z.pkg` from [Releases](https://github.com/vsemik7/multicut/releases/latest).
2. Open it. If macOS blocks it: **System Settings → Privacy & Security → Open Anyway**.
3. Start Premiere and open **Window → Extensions → Multicut**.

## Screenshots

<p>
  <img src="docs/img/en_f2_cameras.jpg" width="31%">
  <img src="docs/img/en_f3_tempo.jpg" width="31%">
  <img src="docs/img/en_f5_result.jpg" width="31%">
</p>

## Building from source

`source/` is the CEP extension. For development, copy or symlink it to `~/Library/Application Support/Adobe/CEP/extensions/com.mediumquality.multicut` and enable unsigned panels:

```bash
for v in 9 10 11 12 13 14; do defaults write com.adobe.CSXS.$v PlayerDebugMode 1; done
```

To build a signed installer, put your own `.p12` certificate in `signing/` and run `build-scripts/build.sh` (see the comments at the top).

---

## Русский

**Автоматический монтаж мультикама по голосу для Adobe Premiere Pro.** Бесплатная замена AutoPod с открытым кодом.

<p align="center"><img src="docs/img/demo_ru.gif" width="380" alt="Демо Multicut"></p>

### Что умеет

Multicut слушает петлички на таймлайне Premiere и ставит камеру того, кто говорит. Подходит для подкастов, разговорных шоу и динамичного развлекательного монтажа.

- **Работает с таймлайном как есть.** Выбираешь любую аудиодорожку для каждого спикера и любую видеодорожку для каждой камеры. Готовить и переставлять ничего не нужно.
- **Несколько человек в кадре.** Для каждой камеры отмечаешь, кого она показывает. Когда говорят одновременно, Multicut уходит на план, где видно всех.
- **Три темпа.** *Быстрый* (динамичный монтаж, реакции на всё), *Умеренный* (разговорное шоу), *Медленный* (подкаст). Любой можно подстроить в «Ручной настройке».
- **Реакции.** Смех, возгласы и короткие реплики получают быструю перебивку на того, кто среагировал.
- **Выключить или удалить.** Лишние куски выключаются или удаляются. Склейки пишутся в копию секвенции, оригинал не трогается.
- **Пресеты.** Раскладку спикеров и камер своего шоу можно сохранить и загрузить в один клик.
- **Быстро.** 51 минута, 6 микрофонов, 3 камеры: около 5 минут от нажатия до готового монтажа, больше 1000 склеек. Анализ звука кэшируется.
- Интерфейс на русском и английском, в стиле Premiere.

### Как пользоваться

1. **Спикеры** — выбери дорожку каждой петлички и подпиши имя.
2. **Камеры** — выбери дорожку каждой камеры и отметь, кто в кадре.
3. **Темп** — быстрый, умеренный или медленный, при желании ручная настройка.
4. **Нарезка** — нажми «Нарезать» и дождись новой секвенции.

Если что-то пошло не так, нажми **Журнал** в панели и приложи скрин к [issue](https://github.com/vsemik7/multicut/issues) или пришли в [Telegram](https://t.me/v_semik).

### Установка

Нужно: macOS (Apple silicon или Intel), Premiere Pro 2022 или новее.

1. Закрой Premiere Pro и скачай `Multicut-x.y.z.pkg` на странице [Releases](https://github.com/vsemik7/multicut/releases/latest).
2. Открой его. Если macOS не даёт: **Системные настройки → Конфиденциальность и безопасность → Всё равно открыть**.
3. Запусти Premiere и открой **Window → Extensions → Multicut**.

### Скриншоты

<p>
  <img src="docs/img/ru_f2_cameras.jpg" width="31%">
  <img src="docs/img/ru_f3_tempo.jpg" width="31%">
  <img src="docs/img/ru_f5_result.jpg" width="31%">
</p>

---

## Contact

Questions, ideas, bugs: [Telegram @v_semik](https://t.me/v_semik) or [GitHub Issues](https://github.com/vsemik7/multicut/issues).
Вопросы, идеи, баги: [Telegram @v_semik](https://t.me/v_semik) или [GitHub Issues](https://github.com/vsemik7/multicut/issues).

## License

MIT © 2026 Medium Quality. Parts of the code are derived from [Podclip](source/LICENSE-podclip.txt) (MIT). Bundled FFmpeg is LGPL, see `source/vendor/ffmpeg/licenses`. Not affiliated with Adobe.
