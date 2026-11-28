# [Pi](https://github.com/earendil-works/pi) extension for [llama.cpp](https://github.com/ggml-org/llama.cpp)

[![npm version](https://badge.fury.io/js/@kushagharahi%2Fpi-llama-extensions.svg)](https://badge.fury.io/js/@kushagharahi%2Fpi-llama-extensions)

## Features
- Performance metrics in the Pi TUI (via Pi's `provider_stream_event` hook — no `fetch` monkey-patching)
  - Live **Prompt Processing %** indicator while prefilling context
  - **Tokens/second** (`Out` decode + `In` prompt eval) in the status footer

> **Note:** Router model auto-discovery (`llama-cpp-auto.ts` in v0.1.0) is now built directly into `@earendil-works/pi-coding-agent` (`builtin:llama.cpp`) via `LLAMA_BASE_URL` and `/llama`.

![tok/s and prompt processing %](screenshot.png)

## Quick start
```bash
pi install npm:@kushagharahi/pi-llama-extensions
```

Point Pi at your `llama-server` router:
```bash
export LLAMA_BASE_URL=http://127.0.0.1:8080
pi
```

## Debug
Set `LLAMA_CPP_EXTENSION_DEBUG=1` to enable verbose logging to `/tmp/llama-cpp-tps.log`.
