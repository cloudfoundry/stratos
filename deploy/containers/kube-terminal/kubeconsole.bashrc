
CYAN="\033[96m"
YELLOW="\033[93m"
GREEN="\033[92m"
RESET="\033[0m"
BOLD="\033[1m"
DIM="\033[2m"

echo -e "${CYAN}Stratos Kubernetes Terminal${RESET}"
echo ""

# kubectl works with clusters one minor version either side of its own, so
# use the kept version nearest the cluster's, the newer on a tie; with no
# version known, the newest. The glob lists them in version order.
KUBECTLS=(/stratos/kubectl_1.*)
USE=${KUBECTLS[-1]}
if [[ "${K8S_VERSION}" =~ ^1\.([0-9]+)$ ]]; then
  WANT=${BASH_REMATCH[1]}
  BEST=
  for f in "${KUBECTLS[@]}"; do
    m=${f##*.}
    d=$(( m > WANT ? m - WANT : WANT - m ))
    if [ -z "${BEST}" ] || [ "${d}" -le "${BEST}" ]; then
      BEST=${d}
      USE=${f}
    fi
  done
fi
mkdir -p "${HOME}/bin"
ln -sf "${USE}" "${HOME}/bin/kubectl"
export PATH=${HOME}/bin:/stratos:$PATH

# Need file permissions to be 500 on Kube Config
# Copy it to the default location ~/.kube/config and change them
export KUBECONFIG=${HOME}/.kube/config
mkdir -p ${HOME}/.kube
cp ${HOME}/.stratos/kubeconfig ${HOME}/.kube/config
chmod 500 ${KUBECONFIG}

export PS1="\033[92mstratos>\033[0m"
alias k=kubectl

# Helm shell completion
source <(helm completion bash)

#helm repo remove stable > /dev/null

if [ ! -f "${HOME}/.firstrun" ]; then
  if [ -f "${HOME}/.stratos/helm-setup" ]; then
    echo "Setting up Helm repositories ..."
    source  "${HOME}/.stratos/helm-setup" > /dev/null

    # helm repo update can take a while, so get the user to do that if they want to use helm
    echo -e "You may need to run ${CYAN}helm repo update${RESET} to update your repositories before using Helm"
    echo ""
  fi

  if [ -f "${HOME}/.stratos/history" ]; then
    cat ${HOME}/.stratos/history > ${HOME}/.bash_history
  fi
fi

# Make Bash append rather than overwrite the history on disk:
shopt -s histappend
# A new shell gets the history lines from all previous shells
PROMPT_COMMAND='history -a'
# Don't put duplicate lines in the history.
export HISTCONTROL=ignoredups

touch "${HOME}/.firstrun"

# Remove any env vars matching KUBERNETES
unset `compgen -A variable | grep KUBERNETES`

echo 
echo -e "${CYAN}kubectl${RESET} and ${CYAN}helm${RESET} commands are available"
echo ""
