---
name: benchmark
description: >-
  Benchmark free or ultra-cheap LLMs (e.g. DeepSeek Flash, GLM Flash, LongCat
  Free) under an OpenCode Go subscription using the Pi coding agent
  (@mariozechner/pi-coding-agent) on a 2019 Intel MacBook Pro (16 GB RAM) with
  OrbStack and an external encrypted APFS hard disk. Covers the in-TUI provider
  probe (fornace/pi-bench /bench), SWE-bench-verified-mini (kyuz0/pi-bench),
  and Terminal-Bench via Harbor (badlogic/pi-terminal-bench). Use when the user
  asks to set up, configure, run, or troubleshoot Pi LLM benchmarks on this
  Intel Mac + OrbStack + OpenCode Go setup.
---

# Benchmark LLMs with Pi Agent on Intel Mac + OrbStack + OpenCode Go

Run repeatable Pi coding agent (`@mariozechner/pi-coding-agent`) evaluations for `$0` promotional and ultra-cheap `opencode-go/*` models on a constrained Intel MacBook Pro backed by an external encrypted APFS spinning drive.

## Inputs — ask when missing

| Input | Placeholder | How it is used |
|---|---|---|
| External encrypted APFS volume name | `<apfs-volume>` | Mounted at `/Volumes/<apfs-volume>` for OrbStack storage and benchmark checkouts. |
| Target model(s) | `<model>` | Model ID(s) under `opencode-go` to evaluate (verify live IDs via `pi --list-models`). |
| Harness(es) to run | `<harness>` | One or more of: provider probe (`fornace/pi-bench`), `SWE-bench-verified-mini` (`kyuz0/pi-bench`), `Terminal-Bench` (`badlogic/pi-terminal-bench`). |
| OpenCode workspace ID or URL | `<workspace-id>` | Only needed when setting up live quota tracking (`@tinysquid/pi-opencode-go-usage`). |

## Ground rules

- **Never commit or print secrets.** Keep `OPENCODE_API_KEY` in shell environment or Pi's `/login` auth store, and never paste the OpenCode Console session cookie into shell history, logs, or git.
- **Verify live model IDs and limits first.** Model slugs and promotional RPD caps on OpenCode Go change frequently; check `pi --list-models` and the OpenCode Console before unattended runs.
- **Ask before destructive or site-packages-mutating actions:** relocating OrbStack data, patching installed `harbor` package files, or deleting Docker images.
- **Keep Extra Usage disabled** in the OpenCode Console before unattended runs so hitting a 5-hour cap returns `429` rather than billing prepaid credits.

## Preconditions

Verify host tools, architecture, external volume mount, and credentials before starting:

```bash
uname -m                                           # expect: x86_64
diskutil info "/Volumes/<apfs-volume>" | grep -E 'File System|Mount Point|Encrypted'
df -h "/Volumes/<apfs-volume>"                     # target >= 50 GB free for container suites
orbctl version
docker info --format '{{.Architecture}} {{.Driver}}'  # expect: x86_64 overlay2
pi --version
bun --version                                      # required for kyuz0/pi-bench
test -n "${OPENCODE_API_KEY:-}" && echo "OPENCODE_API_KEY set"
```

If `pi` or `bun` is missing, install `@mariozechner/pi-coding-agent` (Node.js/npm) and Bun before proceeding.

## Target Environment & Constraints

| Component | Baseline Setup | Operational Rule |
|---|---|---|
| **Host CPU / RAM** | 2019 13" MacBook Pro (1.4 GHz Quad-Core Intel Core i5, 16 GB LPDDR3) | Native `linux/amd64` (`x86_64`) execution—no Rosetta emulation needed for SWE-bench or Terminal-Bench images. Cap OrbStack VM memory at **6–8 GB**. |
| **Container Engine & Storage** | **OrbStack** with data storage on an external encrypted **APFS HDD** (USB 3) | OrbStack stores its virtual disk (`data.img`) on the APFS volume so Docker `overlay2` works over APFS encryption. Run **strictly sequentially (`concurrency = 1`)** to avoid disk-head thrashing. |
| **Agent Harness** | **Pi** (`@mariozechner/pi-coding-agent`) | Minimal system prompt and 4 core tools (`read`, `write`, `edit`, `bash`), keeping baseline token overhead low across multi-turn runs. |
| **Subscription & Models** | **OpenCode Go** (`opencode-go/*`) | Metered by dollar-equivalent token spend across **5-hour (20% of monthly)**, **weekly (50%, resets Mon 00:00 UTC)**, and **monthly (100%)** windows. Keep **Extra Usage** disabled in OpenCode Console. |

### Example Target Models Under `opencode-go`

Model catalogs and promotional terms change; confirm exact IDs and active limits in the OpenCode Console and `pi --list-models` before running:

1. **Promotional `$0` models** (e.g. `opencode-go/longcat-2.5-free`):
   - `$0` input/output/cache pricing while active, but check the current **requests-per-day (RPD)** cap before launching a multi-turn suite—OpenCode/community docs report a **100 RPD** cap on `longcat-2.5-free` (and occasional multi-turn looping), which a 50–89 task agent run (500–4,000+ LLM calls) will quickly exhaust.
   - May require **Settings › Privacy › Regions › Global** enabled in the OpenCode workspace.
2. **Ultra-cheap Flash models** (e.g. `opencode-go/deepseek-v4.1-flash-1017`, `opencode-go/glm-5.3-flash`, `opencode-go/gpt-5.6-luna`):
   - Low quota cost per turn and high KV-cache hit rate in multi-turn loops.
   - Measure actual 5-hour quota consumption on a small pilot before running a full suite.

---

## Step 1 — Configure OrbStack on the External Encrypted APFS HDD

OrbStack stores its actual virtual disk (`data.img`, often 30–50 GB with benchmark images) under `~/Library/Group Containers/HUAQ24HBR6.dev.orbstack/data`, **not** `~/.orbstack` (which only holds lightweight config, sockets, and CLI state). Do **not** manually symlink `~/.orbstack`.

1. **Relocate storage via OrbStack Settings (native):**
   - Open **OrbStack → Settings → Storage**.
   - Change the data storage location to a directory on the external APFS volume (e.g. `/Volumes/<apfs-volume>/orbstack-data`).
2. **Disable auto-start on login (prevents boot race with encrypted external drive):**
   - In **OrbStack → Settings → General**, disable **Start at login** so OrbStack does not start before macOS unlocks and mounts `/Volumes/<apfs-volume>`. Start OrbStack manually via `orbctl start` after unlocking the drive.
3. **Cap VM resources for a 16 GB quad-core i5 MacBook Pro:**

```bash
orbctl config set memory_mib 6144
orbctl config set cpu 3
orbctl config show
orbctl start
docker info --format '{{.Architecture}} {{.Driver}}'   # expect: x86_64 overlay2
```

---

## Step 2 — Configure Pi for OpenCode Go & Quota Tracking

### 1. Authenticate with Pi's Built-in `opencode-go` Provider

Recent `@mariozechner/pi-coding-agent` releases include a built-in `opencode-go` provider backed by `OPENCODE_API_KEY` (or interactive `/login` stored in `~/.pi/agent/auth.json`). Prefer the built-in provider over replacing it in `models.json` so Pi retains accurate `contextWindow`, `maxTokens`, `reasoning`, per-model `api`, and cost metadata:

```bash
export OPENCODE_API_KEY="<your-opencode-api-key>"
pi --list-models | grep -i opencode-go
```

Only create or edit `~/.pi/agent/models.json` if a newly released model is missing from the installed Pi version. Note four schema rules in Pi's `models.json`:
- `baseUrl` for OpenCode Go's OpenAI-compatible endpoint is `https://opencode.ai/zen/go/v1` (verify against OpenCode Go docs / `https://opencode.ai/inference/go`—do **not** use `https://api.opencode.ai/v1`).
- `apiKey` takes a **bare** environment variable name (`"OPENCODE_API_KEY"`, no leading `$`); Pi checks `process.env[value]` and treats unmatched strings as literals.
- Model `id` inside provider `"opencode-go"` must be the **bare** upstream ID (e.g. `"deepseek-v4.1-flash-1017"`), **not** `"opencode-go/deepseek-v4.1-flash-1017"`, otherwise Pi sends a prefixed model name in the request body.
- Defining `"providers": { "opencode-go": { "models": [...] } }` replaces the provider's entire built-in model list; use `modelOverrides` when only tweaking existing built-in models, or include full metadata when defining custom entries:

```json
{
  "$schema": "https://pi.dev/schemas/models.schema.json",
  "providers": {
    "opencode-go": {
      "api": "openai-completions",
      "baseUrl": "https://opencode.ai/zen/go/v1",
      "apiKey": "OPENCODE_API_KEY",
      "models": [
        {
          "id": "deepseek-v4.1-flash-1017",
          "name": "DeepSeek V4.1 Flash 1017 (OpenCode Go)",
          "reasoning": true,
          "contextWindow": 131072,
          "maxTokens": 32768
        },
        {
          "id": "glm-5.3-flash",
          "name": "GLM 5.3 Flash (OpenCode Go)",
          "reasoning": true,
          "contextWindow": 131072,
          "maxTokens": 32768
        },
        {
          "id": "longcat-2.5-free",
          "name": "LongCat 2.5 Free (OpenCode Go)",
          "reasoning": true,
          "contextWindow": 1000000,
          "maxTokens": 262144,
          "cost": { "input": 0, "output": 0, "cacheRead": 0, "cacheWrite": 0 }
        }
      ]
    }
  }
}
```

Confirm the exact `contextWindow`, `maxTokens`, and `api` type (OpenAI Completions vs. Responses vs. Anthropic Messages) for each model before relying on custom entries.

### 2. Install Live Quota Monitor (`pi-opencode-go-usage`)

Install the quota status bar extension to measure exact 5-hour/weekly percentage consumption during pilot runs:

```bash
pi install npm:@tinysquid/pi-opencode-go-usage
```

Obtain your browser's `__Host-console_session` cookie (`st_...`) while signed into `opencode.ai` (Browser DevTools → Application → Cookies). Treat this cookie like a password—it grants full OpenCode Console session access; never paste it into shell commands, logs, or git, and sign out / rotate it if exposed.

Inside Pi, bind your workspace interactively (dialog prompt keeps the cookie out of shell history):

```text
/opencode-go workspace-id <workspace-id>
/opencode-go session-cookie
```

---

## Step 3 — Harness A: In-TUI Provider Probe (`fornace/pi-bench`)

Use `fornace/pi-bench` first to verify connectivity, Time-To-First-Byte (TTFT), streaming throughput, and basic output classification across configured `opencode-go` models (~15–60 seconds, zero Docker overhead).

### Install and Run

```bash
pi install npm:pi-bench
# Fallback if npm installation is unavailable:
# git clone https://github.com/fornace/pi-bench.git ~/.pi/agent/extensions/pi-bench
```

Launch `pi` and run:

```text
/bench
```

- Fires real streaming probes (`stream()`) with up to 8 concurrent probes per provider (bear this in mind if probing models with tight RPM/RPD caps).
- Confirm your target `opencode-go` models respond with status `ok` before starting multi-hour container suites.

---

## Step 4 — Harness B: `SWE-bench-verified-mini` (`kyuz0/pi-bench`)

Evaluates Pi on **50 stratified Python repository bug-fix tasks** (`django`, `sympy`, `scikit-learn`, `pytest`, etc.) inside official `ghcr.io/epoch-research/swe-bench.eval.x86_64.*` containers.

### 1. Setup

Keep the benchmark checkout on your external APFS volume alongside OrbStack storage:

```bash
cd "/Volumes/<apfs-volume>"
git clone https://github.com/kyuz0/pi-bench.git
cd pi-bench
bun install
./scripts/download-swe-mini.sh   # downloads the 50 tasks into tasks/verified-mini/
```

### 2. Verify Provider & Judge Routing Before Running

- **Use `./run-swe-bench.sh`, not `bun run src/index.ts`.** `bun run src/index.ts` executes local/curated tasks directly on your host machine; `./run-swe-bench.sh` runs SWE-bench tasks inside official Docker containers.
- **Check `--provider` and `--judge-model` support in the cloned repo.** Upstream `kyuz0/pi-bench` natively documents `--provider` for `llama.cpp`, `ds4`, `vllm`, and `openrouter`, and routes `--judge-model` separately (omitting `--judge-model` defaults to the agent model, which burns agent quota). Inspect `./run-swe-bench.sh` and `src/` first to confirm:
  1. Whether `--provider opencode-go` passes through to Pi (or needs a small provider entry in the harness), and whether `--model` should be bare (`deepseek-v4.1-flash-1017`) or prefixed (`opencode-go/deepseek-v4.1-flash-1017`).
  2. Which credentials/provider format `--judge-model` expects (e.g., OpenRouter vs. Pi provider), and whether a judge-free mode exists if you want container test execution (`FAIL_TO_PASS`) only.

### 3. Pilot and Batch Sequentially on Intel Mac + HDD

`./run-swe-bench.sh` runs tasks sequentially from a target directory. Use **`--timeout 30` to `45`** (minutes; `30` is the upstream default)—do **not** shrink it to `15` on a 1.4 GHz i5 + USB 3 HDD.

To run a 1-task pilot, a 5-task quota calibration, or 10–15 task batches, stage a subset directory of task JSON files (using symlinks or copies) and pass that directory to `./run-swe-bench.sh`:

```bash
# 1-task pilot
mkdir -p tasks/pilot-1
set -- tasks/verified-mini/*.json
cp "$1" tasks/pilot-1/

./run-swe-bench.sh tasks/pilot-1/ \
  --provider opencode-go \
  --model deepseek-v4.1-flash-1017 \
  --judge-model <verified-judge-model> \
  --platform macbook-i5-2019 \
  --timeout 45

# Slice remaining tasks into batches of 10-15 (e.g. tasks/batch-01/, tasks/batch-02/, ...)
# and run one batch per 5-hour window as needed:
./run-swe-bench.sh tasks/batch-01/ \
  --provider opencode-go \
  --model deepseek-v4.1-flash-1017 \
  --judge-model <verified-judge-model> \
  --platform macbook-i5-2019 \
  --timeout 45
```

### 4. Scoped Disk Hygiene on Constrained Storage

If free space on `/Volumes/<apfs-volume>` drops below 40 GB between batches, remove **only** stopped SWE-bench containers and `ghcr.io/epoch-research/swe-bench*` images—do **not** run `docker image prune -a -f`, which wipes cached Harbor/Terminal-Bench images and unrelated local dev images:

```bash
# Remove exited SWE-bench containers only
docker ps -a --filter status=exited --format '{{.ID}} {{.Image}}' \
  | awk '$2 ~ /^ghcr\.io\/epoch-research\/swe-bench/ { print $1 }' \
  | while IFS= read -r cid; do docker rm "$cid"; done

# Remove SWE-bench images only
docker images --format '{{.Repository}}:{{.Tag}}' 'ghcr.io/epoch-research/swe-bench*' \
  | grep -v ':<none>$' \
  | while IFS= read -r img; do docker rmi "$img"; done
```

---

## Step 5 — Harness C: `Terminal-Bench` via Harbor (`badlogic/pi-terminal-bench`)

Evaluates Pi on **polyglot CLI, systems, compilation, debugging, and DevOps tasks** inside Harbor Docker environments.

### 1. Install `uv`, `pi-terminal-bench`, and `harbor` in One Virtualenv

Install `uv` via Homebrew on macOS (preferred over piping a remote script to `sh`):

```bash
brew install uv
```

If Homebrew is unavailable, download the official installer over TLS 1.2+ to a temporary file, inspect it, and run it only after reviewing:

```bash
set -euo pipefail
tmp="$(mktemp /tmp/uv-install.XXXXXX)"
trap 'rm -f "$tmp"' EXIT
curl --proto '=https' --proto-redir '=https' --tlsv1.2 -fsSL -o "$tmp" https://astral.sh/uv/install.sh
less "$tmp"            # inspect before running
sh -- "$tmp"
```

Clone `badlogic/pi-terminal-bench` onto the external volume and install **both** `pi-terminal-bench` and `harbor` into the **same** `.venv` (do **not** split `harbor` into `uv tool install harbor`, or `--agent-import-path pi_terminal_bench:PiAgent` and site-packages patches will hit different Python environments):

```bash
cd "/Volumes/<apfs-volume>"
git clone https://github.com/badlogic/pi-terminal-bench.git
cd pi-terminal-bench
uv venv
source .venv/bin/activate
uv pip install -e ".[dev]"
# Install harbor into the same .venv if pyproject.toml did not pull it in:
python3 -c 'import harbor' 2>/dev/null || uv pip install harbor
which harbor   # must resolve inside /Volumes/<apfs-volume>/pi-terminal-bench/.venv/bin/harbor
```

### 2. Verify Container Auth Pass-Through for `opencode-go`

`PiAgent` runs Pi **inside** each Harbor Docker container. Upstream `badlogic/pi-terminal-bench` documents forwarding `ANTHROPIC_OAUTH_TOKEN`, `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, and `GEMINI_API_KEY`. Before running an `opencode-go/*` model:

1. Inspect `pi_terminal_bench/` (`agent.py` / `pi_agent.py`) to confirm whether `OPENCODE_API_KEY` is forwarded into the container environment. If not, add `OPENCODE_API_KEY` pass-through in your local editable checkout.
2. Confirm the version of `@mariozechner/pi-coding-agent` installed inside the container natively supports `opencode-go` and the target model ID (otherwise stage or mount your `models.json` inside the container too).

### 3. Check & Apply the Harbor `upload_dir` Patch (If Still Needed)

Older Harbor versions have a `docker compose cp` directory-nesting bug when an agent creates `/tests` during a run (copying verifier files into `/tests/tests/test.sh` instead of `/tests/test.sh`). First inspect `harbor/environments/docker/docker.py` in `.venv` to check whether your installed Harbor version already appends `/.` or fixed `upload_dir`. If the unpatched block is present, apply the patch once (and re-check after any `harbor` upgrade, which overwrites site-packages):

```bash
python3 -c '
import inspect
from pathlib import Path
import harbor.environments.docker.docker as m

p = Path(m.__file__)
t = p.read_text()
old = """    async def upload_dir(self, source_dir: Path | str, target_dir: str):
        await self._run_docker_compose_command(
            [
                "cp",
                str(source_dir),
                f"main:{target_dir}",
            ],
            check=True,
        )"""
new = """    async def upload_dir(self, source_dir: Path | str, target_dir: str):
        source = str(source_dir).rstrip("/") + "/."
        await self._run_docker_compose_command(
            [
                "cp",
                source,
                f"main:{target_dir}",
            ],
            check=True,
        )"""
if new in t:
    print("Harbor docker.py already patched:", p)
elif old in t:
    p.write_text(t.replace(old, new, 1))
    print("Patched Harbor docker.py:", p)
else:
    print("upload_dir differs from expected upstream block; inspect manually:", p)
    if hasattr(m, "DockerEnvironment") and hasattr(m.DockerEnvironment, "upload_dir"):
        print(inspect.getsource(m.DockerEnvironment.upload_dir))
'
```

### 4. Run Terminal-Bench Tuned for 1.4 GHz i5 + External HDD

Confirm exact task-filtering flags with `harbor run --help` for your installed Harbor version:
- **`-n 1` (`--n-concurrent 1`):** concurrency limit only—it does **not** cap the number of tasks. Always combine with `--n-tasks` (`-l`) or `--task-name` (`-t`) for pilots and batches.
- **`--timeout-multiplier 2.0` (or `2.5`):** prevents C/Rust compilation and heavy file I/O on the mobile i5 + encrypted APFS HDD from causing false timeouts.

```bash
# 1-task smoke test with the built-in oracle agent (zero LLM calls; validates Harbor + OrbStack)
harbor run -d terminal-bench@2.0 -a oracle -n 1 --n-tasks 1 --jobs-dir ./jobs

# 5-task pilot with Pi on an OpenCode Go model (verify OPENCODE_API_KEY is exported)
harbor run \
  -d terminal-bench@2.0 \
  --agent-import-path pi_terminal_bench:PiAgent \
  -m opencode-go/deepseek-v4.1-flash-1017 \
  -n 1 \
  --n-tasks 5 \
  --timeout-multiplier 2.0 \
  --jobs-dir ./jobs

# Run specific task slices (use -t/--task-name and -x/--exclude-task-name to batch)
harbor run \
  -d terminal-bench@2.0 \
  --agent-import-path pi_terminal_bench:PiAgent \
  -m opencode-go/deepseek-v4.1-flash-1017 \
  -n 1 \
  -t <task-name-or-glob> \
  --timeout-multiplier 2.0 \
  --jobs-dir ./jobs
```

Inspect results after completion:

```bash
harbor view ./jobs
```

---

## Quota-Safe Batching Strategy for OpenCode Go

1. **Confirm Extra Usage is OFF:** Check `https://opencode.ai/workspace/<workspace-id>/go` before any unattended run so hitting a 5-hour cap returns `429` instead of billing prepaid credits.
2. **Validate infrastructure at zero LLM cost first:** Run Harbor's `-a oracle -n 1 --n-tasks 1` smoke test (and a 1-task pilot on SWE-bench) to verify Docker storage, image pulls, and timeouts before spending quota. Only run a full 50–89 task baseline on a `$0` model (such as `longcat-2.5-free`) after confirming its current RPD limit in OpenCode Console accommodates ~500–4,000 agent requests.
3. **Calibrate batch size from a 5-task pilot:**
   - Measure the 5-hour quota delta `p%` via `/opencode-go` in Pi after 5 representative tasks (one 5-hour window = 20% of the monthly allowance, so 5 tasks at `p%` of the 5-hour bar = `0.2 * p%` of the monthly bar).
   - Project full-suite usage: a 50-task suite needs roughly `10 * p%` of a 5-hour window (`2 * p%` of monthly).
   - If `p > 10%` of the 5-hour bar (meaning 50 tasks would exceed one 5-hour window), slice runs to stay under ~70–80% of a single 5-hour window per batch (batch size `floor(75 / (p / 5))` tasks; e.g. at `p = 20–35%`, run 10–15 tasks per 5-hour window) using batch directories in Step 4 or `--n-tasks` / `-t` / `-x` in Step 5.
4. **Bound runaway agent loops:** Use per-task timeouts (`--timeout` in `kyuz0/pi-bench`, `--timeout-multiplier` / `--agent-timeout-multiplier` in Harbor) so a wedged container cannot burn a full 5-hour window. If your installed Pi / adapter version exposes an explicit turn cap, configure it too—verify available flags via `pi --help` / harness source rather than assuming one exists.
