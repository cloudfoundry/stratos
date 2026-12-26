---
title: Stratos on EKS
sidebar_label: Stratos on EKS
---

## EKS Setup

Follow the instructions outlined in https://docs.aws.amazon.com/eks/latest/userguide/getting-started.html to deploy an EKS cluster.

If you plan to deploy SCF in the cluster, make the following modifications when creating the worker nodes.
- Set `NodeInstanceType` to `t2.large`
- Set `NodeInstanceVolume` to `75`

## Helm Setup

Install [Helm](https://helm.sh/docs/intro/install/) 3 or 4.

## Storage Class

Stratos needs a storage class for its database. EKS creates the volumes with the [Amazon EBS CSI driver](https://docs.aws.amazon.com/eks/latest/userguide/ebs-csi.html), which must be installed in the cluster.

An EBS volume belongs to one availability zone. `WaitForFirstConsumer` creates it in the zone where the pod runs. Save the following to `storage_class.yaml`.
```
kind: StorageClass
apiVersion: storage.k8s.io/v1
metadata:
  name: stratos-ebs
provisioner: ebs.csi.aws.com
parameters:
  type: gp3
reclaimPolicy: Retain
volumeBindingMode: WaitForFirstConsumer
```
To create the storage class, execute the following:
```
$ kubectl apply -f storage_class.yaml
```

## Stratos Deployment

To deploy Stratos on EKS, the following configuration overrides are required, save the following to a file named `stratos-values.yaml`.
```
storageClass: stratos-ebs
useLb: true
```

Install `stratos` with Helm. Until Stratos 5.8.0 is released, add `--devel`: see [Installation](install.md#installation).
```
$ helm install stratos oci://ghcr.io/cloudfoundry/stratos/charts/console -f stratos-values.yaml --namespace stratos --create-namespace
```
