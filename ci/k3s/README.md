# Homelab CI (ARC on k3s + macOS self-hosted)

Las pull requests y los pushes a `main` usan runners de GitHub para que las
comprobaciones no dependan de la disponibilidad del homelab. Un
`workflow_dispatch` manual puede seguir usando el homelab con
`use_github_hosted=false`.

| Job | `runs-on` (automático) | `runs-on` (manual con `use_github_hosted=false`) |
| --- | --- | --- |
| Frontend / Python Linux / Rust Linux | `ubuntu-24.04` | `arc-xyz-speechstudio` |
| Python macOS / Rust macOS | `macos-latest` | `self-hosted,macOS,k3s` |
| Python Windows / Rust Windows | `windows-latest` | no se ejecutan |

## Apply Linux ARC scale set

```bash
kubectl apply -f ci/k3s/autoscaling-runner-set.yaml
kubectl -n arc-systems get pods -l actions.github.com/scale-set-name=arc-xyz-speechstudio
kubectl get autoscalingrunnerset -n arc-runners arc-xyz-speechstudio
```

Reuses existing `gh-arc-pat` + `arc-deployer` (same pattern as `arc-reverse-anything`).

## macOS runner

On the Mac:

```bash
./config.sh --url https://github.com/xyz-rainbow/xyz-speechstudio \
  --token "$REG_TOKEN" \
  --labels self-hosted,macOS,k3s \
  --name speechstudio-macos
./run.sh
```

`ssh-homelab.conf` is gitignored.
