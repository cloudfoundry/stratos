---
id: kubernetes
title: Deploying in Kubernetes
sidebar_label: Overview 
---

Stratos can be deployed to Kubernetes using [Helm](https://helm.sh).

The chart is published with each Stratos release, from 5.8.0 on. See the [installation guide](kubernetes/install.md).

You will need a Kubernetes cluster, version 1.35 or later, and a machine from which to run the deployment commands.

You will need to have both the `kubectl` and `helm` CLIs installed and available on your path. They should be configured to be able to communicate with your Kubernetes environment.

To move from the 4.x chart, see the [upgrade notes](upgrade-notes.md#moving-from-the-4x-chart).
