# Младший брат 0.3.0 — статус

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
