#!/usr/bin/env bash
# Install the NVIDIA compute driver (headless) for the GT 1030 on Ubuntu 24.04 and enable
# GPU access in Docker. Run in two steps:
#
#   sudo ./install-nvidia.sh            # installs driver (+ container toolkit if needed)
#   sudo reboot
#   sudo ./install-nvidia.sh --verify   # checks nvidia-smi and GPU inside Docker
#
# Driver branch 580 is the last one that supports Pascal (GT 1030, compute 6.1); stay on
# CUDA 12.x userspace (CUDA 13 dropped Pascal). The "-server" + --gpgpu variant installs
# Canonical-signed prebuilt kernel modules (no DKMS build) and no X/desktop components —
# the Intel iGPU keeps driving the console.
set -euo pipefail

BRANCH=580
CUDA_TEST_IMAGE="nvidia/cuda:12.4.1-base-ubuntu22.04"

log()  { printf '\n\033[1;34m==> %s\033[0m\n' "$*"; }
warn() { printf '\033[1;33m!! %s\033[0m\n' "$*"; }
die()  { printf '\033[1;31mxx %s\033[0m\n' "$*"; exit 1; }

[[ $EUID -eq 0 ]] || die "run with sudo"

docker_is_snap() { snap list docker >/dev/null 2>&1; }

verify() {
  log "nvidia-smi"
  nvidia-smi || die "driver not loaded — did you reboot? check: lsmod | grep nvidia; dmesg | grep -i nvidia"

  log "GPU inside Docker ($CUDA_TEST_IMAGE)"
  docker info 2>/dev/null | grep -E "Runtimes|CDI spec" || true
  if docker run --rm --runtime=nvidia --gpus all "$CUDA_TEST_IMAGE" nvidia-smi -L; then
    log "OK — use:  docker run --runtime=nvidia --gpus all ..."
  elif docker run --rm --device nvidia.com/gpu=all "$CUDA_TEST_IMAGE" nvidia-smi -L; then
    log "OK — use:  docker run --device nvidia.com/gpu=all ...   (CDI)"
  elif docker run --rm --gpus all "$CUDA_TEST_IMAGE" nvidia-smi -L; then
    log "OK — use:  docker run --gpus all ..."
  else
    if docker_is_snap; then
      warn "snap Docker could not reach the GPU. Try:"
      warn "  sudo snap connect docker:opengl :opengl"
      warn "  sudo snap set docker nvidia-support.disabled=false && sudo snap restart docker"
      warn "  sudo snap logs docker -n 100 | grep -i nvidia"
    fi
    die "docker --gpus all failed"
  fi
  exit 0
}

[[ "${1:-}" == "--verify" ]] && verify

# ── preflight ────────────────────────────────────────────────────────────────
log "Preflight"
. /etc/os-release
[[ "$ID" == "ubuntu" ]] || die "Ubuntu only (found $ID)"
lspci | grep -qi 'nvidia' || die "no NVIDIA GPU on the PCI bus"
lspci | grep -i nvidia | head -1
if command -v mokutil >/dev/null && mokutil --sb-state 2>/dev/null | grep -q enabled; then
  warn "Secure Boot is enabled — signed prebuilt modules should still load; if not, you'll be asked to enroll a MOK key on reboot"
fi
if nvidia-smi >/dev/null 2>&1; then
  warn "an NVIDIA driver is already active:"; nvidia-smi --query-gpu=name,driver_version --format=csv
fi

# ── driver ───────────────────────────────────────────────────────────────────
log "Installing NVIDIA $BRANCH-server compute driver"
apt-get update
apt-get install -y ubuntu-drivers-common
ubuntu-drivers install --gpgpu "nvidia:${BRANCH}-server"
apt-get install -y "nvidia-utils-${BRANCH}-server"   # nvidia-smi

# Make sure nouveau stays out of the way (the driver package normally does this).
if [[ ! -f /etc/modprobe.d/blacklist-nvidia-nouveau.conf ]] && ! grep -rqs 'blacklist nouveau' /etc/modprobe.d /lib/modprobe.d; then
  printf 'blacklist nouveau\noptions nouveau modeset=0\n' > /etc/modprobe.d/blacklist-nouveau.conf
  update-initramfs -u
fi

# ── Docker GPU access ────────────────────────────────────────────────────────
if docker_is_snap; then
  # Canonical's Docker snap bundles the NVIDIA container toolkit and enables it when it
  # finds the host driver; nothing to install on the host. It picks the driver up after
  # the reboot (the snap restarts with the system).
  log "Docker is the snap — enabling its built-in NVIDIA support"
  # The opengl interface exposes the host driver libraries (libnvidia-ml, libcuda) to the
  # snap; without it the snap can't generate its CDI spec or register the nvidia runtime.
  snap connect docker:opengl :opengl
  snap set docker nvidia-support.disabled=false || warn "could not set nvidia-support (older snap?) — check after reboot with --verify"
elif command -v docker >/dev/null; then
  log "Installing nvidia-container-toolkit for apt/Docker CE"
  curl -fsSL https://nvidia.github.io/libnvidia-container/gpgkey \
    | gpg --dearmor --yes -o /usr/share/keyrings/nvidia-container-toolkit-keyring.gpg
  curl -fsSL https://nvidia.github.io/libnvidia-container/stable/deb/nvidia-container-toolkit.list \
    | sed 's#deb https://#deb [signed-by=/usr/share/keyrings/nvidia-container-toolkit-keyring.gpg] https://#' \
    > /etc/apt/sources.list.d/nvidia-container-toolkit.list
  apt-get update
  apt-get install -y nvidia-container-toolkit
  nvidia-ctk runtime configure --runtime=docker
  systemctl restart docker
else
  warn "Docker not found — skipping container setup"
fi

log "Done. Reboot to load the driver, then run:  sudo $0 --verify"
warn "Rebooting restarts every container on this host (escronet prod, immich)."
