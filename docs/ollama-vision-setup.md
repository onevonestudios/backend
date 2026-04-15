# Ollama Vision Setup

Ollama must be installed and running on whatever machine the backend runs on before the local vision provider will work.

## 1. Install Ollama

**macOS**
```bash
brew install ollama
```

**Linux**
```bash
curl -fsSL https://ollama.com/install.sh | sh
```

Or download manually from [ollama.com](https://ollama.com).

## 2. Pull the Vision Model

Downloads ~4–5 GB (one-time):

```bash
ollama pull qwen2.5vl:7b
```

> Note: requires Ollama 0.7.0+. Run `ollama --version` to check, and `brew upgrade ollama` to update.

Fallback if unavailable:

```bash
ollama pull llama3.2-vision:11b
```

## 3. Keep Ollama Running

- **macOS** — runs as a menu-bar app automatically after install
- **Linux** — run as a background service:

```bash
ollama serve
```

Or set up a systemd service so it starts on boot.

Ollama listens on `http://localhost:11434` by default.

## 4. Configure the Backend

Add to `.env`:

```env
VOD_SCORE_AGENT_PROVIDER=ollama
VOD_SCORE_OLLAMA_BASE_URL=http://localhost:11434
VOD_SCORE_OLLAMA_MODEL=qwen2.5vl:7b
```

## Hardware Requirements

| Setup | Min RAM/VRAM | Speed per frame call |
|---|---|---|
| M-series Mac (Metal GPU) | 8 GB unified memory | ~1–3 s |
| Linux + NVIDIA GPU | 8 GB VRAM | ~1–3 s |
| CPU only (any) | 16 GB RAM | ~10–30 s |

## Remote Ollama (optional)

`VOD_SCORE_OLLAMA_BASE_URL` can point to any reachable Ollama instance, so you can run Ollama on a separate GPU server:

```env
VOD_SCORE_OLLAMA_BASE_URL=http://gpu-server.internal:11434
```

> Ollama has no authentication by default — keep it on a private network and never expose it publicly.

## Fallback Behaviour

The `auto` provider falls back gracefully if Ollama is not configured, so the pipeline will continue to use OCR until Ollama is set up:

```
auto → Anthropic (if ANTHROPIC_API_KEY set)
     → Ollama    (if VOD_SCORE_OLLAMA_BASE_URL set)
     → OCR       (always available)
```
