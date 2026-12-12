#!/usr/bin/env bash
set -euo pipefail

bin="${RUNNER_TEMP:?}/dealflow-kube-bin"
mkdir -p "$bin"
scratch=$(mktemp -d)
trap 'rm -rf -- "$scratch"' EXIT
download() {
  local url=$1 checksum=$2
  curl -fsSL --retry 3 "$url" -o "$scratch/download"
  printf '%s  %s\n' "$checksum" "$scratch/download" | sha256sum --check
}
download https://get.helm.sh/helm-v4.3.3-linux-amd64.tar.gz   6cdf79e68da335e67f615c89c9ff090ff4733dbfef5ee8fd5f93ffbdd7460656
tar -xzf "$scratch/download" -C "$scratch" linux-amd64/helm
install -m 755 "$scratch/linux-amd64/helm" "$bin/helm"
download https://github.com/yannh/kubeconform/releases/download/v0.8.0/kubeconform-linux-amd64.tar.gz   9bc2bffbf71f261128533edaf912153948b7ff238f9a531ae6d34466ec287883
tar -xzf "$scratch/download" -C "$scratch" kubeconform
install -m 755 "$scratch/kubeconform" "$bin/kubeconform"
if [[ ${1:-} == kind ]]; then
  download https://github.com/kubernetes-sigs/kind/releases/download/v0.33.0/kind-linux-amd64     aee6151561422756b764a4ae28e7f44cda5af5a9eead3cc9985112b1de8d8e0d
  install -m 755 "$scratch/download" "$bin/kind"
  download https://dl.k8s.io/release/v1.35.8/bin/linux/amd64/kubectl     874d5e72dbb819f43cff16bcd1e4f8bac5b7f2361fe1e55049b0a6c676fb0cbf
  install -m 755 "$scratch/download" "$bin/kubectl"
fi
printf '%s\n' "$bin" >> "${GITHUB_PATH:?}"
