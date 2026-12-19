# The images that check-chart.sh and check-install.sh run. Nothing is built
# from this file: the scripts read each image by its AS name, and Dependabot
# updates images it finds on a FROM line.
FROM helmunittest/helm-unittest:4.3.2-1.3.0@sha256:417b0cd795f7448a0489d4434997b032074a8c89268abc35f37a334621dd224e AS helm-unittest
FROM ghcr.io/yannh/kubeconform:v0.8.0@sha256:faffaf43f95aa6425306e1ab8d6fcad72acb9049158f38e574c085ea1ec0f64e AS kubeconform
# The oldest Kubernetes release the chart supports, and the newest that kind
# has an image for: https://github.com/kubernetes-sigs/kind/releases
FROM kindest/node:v1.35.8@sha256:07b2536e30b803ed61d1677a79df6115f798ce64c80f9e22f6ed45afd09323c0 AS kubernetes-1.35
FROM kindest/node:v1.37.0@sha256:a1ed56cfb0e7b93589bdf97c8cd566405a265939e3620fc4f5de89adff580ae5 AS kubernetes-1.37
# The current long-term support release
FROM mysql:9.7 AS mysql
