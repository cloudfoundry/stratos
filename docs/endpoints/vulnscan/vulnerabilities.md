---
title: Vulnerabilities
sidebar_label: Vulnerabilities
---

The Vulnerabilities pages show the known vulnerabilities in the droplets of
your Cloud Foundry apps, as a scanner found them. They are there once an
administrator has [registered a scanner](vulnscan.md), for every Cloud Foundry
that it serves and that you are connected to.

![The Vulnerabilities page, by CVE](../../images/screenshots/vulnscan-apps.png)

## What you can see

The scanner decides by your roles in Cloud Foundry. Being an administrator of
Stratos adds nothing.

| Your role | Apps and Look up a CVE | Orgs | Scanner status |
| --- | --- | --- | --- |
| Admin, read-only admin or global auditor | All apps | All orgs | Yes |
| Org manager | All apps of the org | The org | No |
| Org auditor | No | The org, without the names of its apps | No |
| Space developer, manager, auditor or supporter | All apps of the space | No | No |

A new role counts after about a minute. The switch at the top of the pages has
those that you may see. With only one, there is no switch.

## Apps

**Vulnerabilities** in the side navigation opens the page for apps: how many
droplets and apps are affected, the findings by severity, and a list **by app,
CVE, package or buildpack**.

- **Filters** narrow the page to a Cloud Foundry, org, space or app, and to a
  severity. The address of the page has the filters, so a view can be
  bookmarked or shared.
- **Droplets** chooses which droplets count: **Running**, **Deployable, not
  running** (an app could go back to them) and **Failed to start**. At first it
  is the running ones.
- **Statistics** shows cards in place of the rows of a list, such as the apps
  with the most critical findings.
- **Export findings** saves what the filters leave as CSV or JSON lines, one file
  per Cloud Foundry. A large export can take a minute or more.

A finding is one vulnerability in one package of one droplet, so an app can have
the same CVE more than once. **About these counts** says what the numbers of a
list count.

A column **Title** says what is wrong: Trivy's title, or else the first line of
Grype's description. It is in the lists by app and by CVE, in the list by CVE on
the page for orgs, on an app's **Vulnerabilities** tab and in the findings of
several IDs on **Look up a CVE**. It needs scanner v0.1.0-alpha.6 or later, and
the titles come with the first results after the scanner's upgrade. A list that
has had no title has no such column.

## Orgs

**Orgs** compares orgs: how many of an org's apps and instances are affected,
its vulnerabilities by severity, and what its apps were doing at the scanner's
last check. An org opens its vulnerabilities, and a vulnerability opens the
orgs that have it. Here each vulnerability of an org counts once, however many
of its apps have it.

## Look up a CVE

**Look up a CVE** answers whether the apps you can see have some vulnerabilities,
up to 100 at a time:

1. Choose them in the field. Its list has the vulnerabilities in the current
   droplets of the apps you can see, the worst first. Type a part of an ID, or
   words of a title, to narrow it: those with the text in their ID come first.
   The title of the highlighted one stands under the list; with a mouse that is
   the one under the pointer. By touch, choose one and read its title under its
   ID, and **Remove** it if it is the wrong one. The list stays open, so you can
   choose several.
2. An ID that is not in the list can be added too: type the whole CVE, GHSA or GO
   ID and choose **Add**. That an ID is not in the list does not mean that no app
   has it.
3. **Look up** asks the scanners about them. The page answers each, and lists the
   findings of them all.

You can also paste several IDs at once, for example from a security advisory,
with spaces, line breaks, commas or semicolons between them. What is not an ID is
named and stays in the field, and the others are chosen.

What you have chosen stands under the field, each ID with its title if it
has one. **Remove** takes an ID out, with its answer and its findings.

The address of the page has the IDs that were looked up, so you can share it;
others get the answer for the apps that they can see.

![Looking up a CVE](../../images/screenshots/vulnscan-cve.png)

- **"No app you can see is affected"** appears only when everything was checked
  for that ID.
- **"… was not found in what could be checked"** means that something was not. The
  page lists what: apps that are not scanned yet, a program whose version could
  not be read, a database that is out of date, or a Cloud Foundry that did not
  answer. With several IDs, a line that is about some of them names them.

A scanner can know a vulnerability by its CVE ID only. When a GHSA or GO ID
gives no result, look up the CVE ID too.

## Scanner status

**Scanner status** shows how far the results can be relied on, for each Cloud
Foundry: when the scanner last checked for new apps, how many apps and droplets
are scanned, why scans failed, and the age of the vulnerability databases. It
also counts the buildpacks in droplets with findings, with a link to them.

![Scanner status](../../images/screenshots/vulnscan-status.png)

## The vulnerabilities of one app

An app's Summary has a **Vulnerabilities** card with the findings in its current
droplet, by severity. **Details**, or the **Vulnerabilities** tab, lists each of
them, and adds the other droplets it could run and the history of its scans.
While a deployment is under way the app can have two current droplets: the list
then says which of them has the finding.

Both say when the current droplet is not fully scanned. Of an app that runs, the
tab also says when the droplet has a program whose version could not be read. Such
a program was not checked, so its vulnerabilities are not in the numbers.

## When something is missing

The pages say what is not in the numbers, instead of leaving it out:

- **A Cloud Foundry without an answer** is named with the reason, such as "not
  connected" or "unreachable". When the scanner refused your session, connect the
  endpoint again. If that does not help, ask your administrator.
- **Programs that could not be read** are in a droplet, but the scanner could not
  tell their version, so their vulnerabilities are not known. **Show the
  programs** lists them with the reason. It does not mean that they are harmful.
