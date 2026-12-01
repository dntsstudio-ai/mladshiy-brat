# Младший брат 0.4.0 — статус

Основа: твоя версия 0.2.2 (llama-cpp-2 0.1.161, патч Qwen2 tied embeddings в workflow сохранён без изменений).

## Что изменено относительно 0.2.2
- Cargo: фича `vulkan` (`--features vulkan`), workflow ставит Vulkan SDK и собирает с GPU по умолчанию (галочка при ручном запуске). Для Windows CI закреплён `windows-2022`, MSVC developer environment и CMake/Ninja: это обходит сбой вложенного Visual Studio ExternalProject `vulkan-shaders-gen` (`C1083` / `VCEnd`), найденный в Actions.
- Движок: `n_gpu_layers`, окно контекста из настроек (по умолчанию 8192), обработка запроса порциями по 512 токенов, остановка генерации, корректная сборка UTF-8 из токенов, обрезка и сжатие длинной истории.
- Чаты: `chats/*.json` (атомарная запись), автоназвание, режимы chat/code.
- Инструменты (`read_file`, `list_dir`, `write_file`, `run_command`, `web_search`, `web_fetch`) — каждый вызов через окно подтверждения.
- Обучение: уроки (zstd), экспорт JSONL, учитель по OpenAI-совместимому API.
- Интерфейс: переписан, индикатор состояния, «ход мысли», плавный вывод по кадрам.

## Исправление сборки 0.3.1
- В логе 0.3.0 `llama-cpp-sys-2` падал при конфигурации `ggml-vulkan`: вложенный `vulkan-shaders-gen` создавал Visual Studio project, затем MSBuild не мог корректно выполнить configure/install. Это не ошибка Rust-кода или GGUF-модели.
- Workflow переведён на `windows-2022` и генератор `Ninja`; `ilammy/msvc-dev-cmd@v1` подготавливает `cl.exe`, `INCLUDE` и `LIB`, необходимые Ninja для MSVC. GPU/Vulkan не отключён.
- Патч Qwen2 tied embeddings сохранён.

## Проверка
- Типы TypeScript прогнаны: остались только ошибки из-за отсутствия `@types/react` в среде подготовки (`npm install` их ставит).
- Вызовы llama-cpp-2 сверены с твоим рабочим кодом 0.2.2 (токенизация, batch, сэмплер, контекст).
- Rust в среде подготовки скомпилировать не удалось (нет доступа к crates.io), поэтому `cargo check`, сборку NSIS и запуск на модели нужно выполнить в GitHub Actions и на ПК. Если появятся ошибки компиляции — присылай текст.


## Build fix 0.3.2 — Clang/MSVC STL compatibility

The 2026-12-01 GitHub Actions log confirmed that the Ninja/MSVC environment fix worked. The new failure occurred while compiling `vulkan-shaders-gen.cpp`: the workflow installed LLVM/Clang 18, but the Windows MSVC standard library in the runner requires Clang 19.0.0 or newer (`STL1000`).

The workflow now installs LLVM/Clang 20 and verifies the `clang-cl.exe` version before starting the native Vulkan build. The Vulkan feature, Ninja generator, MSVC developer environment, and Qwen2 tied-embedding patch are retained. This is a source/workflow fix; a successful Windows build has not yet been run in this environment.


## 0.4.0
- Основа — твоя версия 0.3.2 (workflow с Ninja, windows-2022, Clang 20 сохранён без изменений).
- Вылет при загрузке 4-гигабайтной модели: нативное падение Vulkan из-за нехватки видеопамяти при 99 слоях. Теперь 99 = автоподбор по `nvidia-smi` (если недоступен — предполагается ~3,3 ГБ свободных), плюс файл-метка `load_guard.txt` в папке настроек: при аварии следующий запуск снижает слои и контекст.
- Кэш контекста: постоянный контекст llama.cpp в `EngineState` (Box<LlamaModel> + контекст с продлённым временем жизни, unsafe), повторное использование общего префикса через `clear_kv_cache_seq`. Подборки из уроков и знаний вставляются перед последним вопросом, чтобы не ломать префикс.
- Рисование: команды `sd_status`, `sd_install_engine` (GitHub API → zip → `tar -xf`), `sd_download_model`, `sd_generate` (процесс `sd-cli`, прогресс из stderr), `sd_gallery`, `sd_image`, `sd_delete_image`, `sd_stop`; вкладка `Draw.tsx`.
- Не проверено: компиляция Rust этих изменений (нет crates.io в среде подготовки) — если `cargo` выдаст ошибки, пришли текст.

## 0.4.1
- Лог показал: вылет происходит сразу после «Инициализирую backend llama.cpp», то есть ещё до загрузки модели — падает сама инициализация Vulkan-движка (драйвер/Vulkan на ПК), а не нехватка видеопамяти.
- Перед инициализацией сборка с Vulkan запускает проверку в отдельном процессе (`--probe-gpu`). Если она падает, вместо закрытия приложения показывается ошибка с советом собрать версию без GPU.

## 0.4.2
- Лог 0.4.1 (сборка без GPU) показал тот же вылет сразу после «Инициализирую backend llama.cpp», и в журнале нет ни одной строки самого llama.cpp. Причина не установлена (не Vulkan, раз GPU выключен).
- Теперь первая загрузка каждой модели сначала проверяется в отдельном процессе (`--probe-load`). Если он падает, приложение не закрывается, а показывает код аварии Windows (например 0xC000001D — несовместимые инструкции процессора, 0xC0000005 — обращение к памяти, 0xC0000409 — аварийное завершение) и последние строки журнала llama.cpp. Полный журнал: `probe.log` в `%APPDATA%\app.mladshiybrat.desktop\`.

## 0.4.3
- Проба 0.4.2 показала код 0xC000001D (недопустимая инструкция) прямо при инициализации движка, ещё до чтения модели: ggml собран с AVX/AVX2/FMA, а процессор на этом ПК их не поддерживает. Так же объясняется и вылет сборки с GPU в 0.3.2.
- Workflow: новая галочка `cpu_compat` (по умолчанию включена). Перед сборкой в `llama.cpp/CMakeLists.txt` ставятся принудительные значения GGML_AVX/AVX2/FMA/F16C/BMI2/AVX512 = OFF. Процессорный движок станет медленнее; с `gpu` = true основную работу берёт видеокарта.
- При коде 0xC000001D приложение показывает, каких инструкций нет у процессора.
- Не проверено: сам патч CMake на Windows-сборке (имена опций ggml взяты из llama.cpp; если сборка упадёт на этом шаге — пришли лог).
