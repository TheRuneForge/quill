# Ubuntu baseline

This page is for coding agents and maintainers. Read it before you change a runner label, a package install in a workflow, the Dockerfile base image or the Dependabot configuration.

## The rule

- Every job on Linux runs on `ubuntu-latest`, which is Ubuntu 26.04 LTS (Resolute Raccoon, released April 2026). Do not write a fixed label such as `ubuntu-26.04`.
- Only APT packages from the Ubuntu archive are used as toolchains. A package a workflow or the Dockerfile installs is pinned to its major and minor version with a wildcard: `package=22.22.*`. The pin is written in the `apt-get install` command and listed in the table below. The patch part and the Ubuntu revision float, so security fixes in `-updates` and `-security` are taken without a change here. Nothing else installs, checks or updates these packages: no script, no test, no bot. (The npm packages of `app/` and the Python requirements are not toolchains; Dependabot manages those.)
- Only the named packages are pinned. What they depend on is resolved by apt from the archive as it is when the job runs, including the archive's security updates. `--allow-downgrades` is in the command because the runner image can already hold a newer version of a pinned package, and the pin has to win.
- `-o Acquire::Retries=3` makes apt retry a download that fails. Without it a single dropped connection to the archive fails the job (it did, on `security.ubuntu.com`).
- `echo /usr/bin >> "$GITHUB_PATH"` makes the installed programs come before the toolchains the runner image ships itself.
- Do not use `setup-node`, `setup-python`, `dtolnay/rust-toolchain` or similar actions for a toolchain.
- Dependabot does not manage these packages: `.github/dependabot.yml` has no ecosystem for them. It keeps updating the actions, the npm packages, the Python requirements and the Docker base image digest. The floating part of an apt pin is the part the archive moves, which on an installed machine is also what unattended upgrades take.

## Reference: what Ubuntu says is new in 26.04

The page to point at is the Ubuntu 26.04 LTS release notes, [summary for LTS users](https://documentation.ubuntu.com/release-notes/26.04/summary-for-lts-users/) (last updated 14 October 2026), section "Development". It says, among other things:

> Python has been updated from version 3.12 to 3.14. … Rust has been updated from version 1.75 to 1.93, while 1.91 and 1.92 are also available. … OpenJDK has been updated from version 21 to 25.

The same page gives GCC 14 to 15.2, LLVM 18 to 21 and glibc 2.39 to 2.43. It does not mention Node.js, npm, pipx, pip or venv; for those the archive is the source. [Changes in 26.04.1](https://documentation.ubuntu.com/release-notes/26.04/1/) (point release 27 August 2026) lists bug fixes in Main and Restricted and mentions none of the packages below, so the point release did not change them.

For the exact version of one package, use `https://packages.ubuntu.com/resolute/<package>`, or the archive index `http://archive.ubuntu.com/ubuntu/dists/resolute/<main|universe>/binary-amd64/Packages.gz`. The release notes disagree with the archive on Go (1.25 in the notes, `golang-go` 1.26 in the archive). No Go is installed here.

## The packages

Versions were read from the Ubuntu archive indexes (`dists/resolute`, `dists/resolute-updates`, `dists/resolute-security`) on 2026-11-30. `apt-get install -s 'package=major.minor.*'` shows that a pin still matches. "Newest in updates" is the newest version in `resolute-updates` or `resolute-security` on that date; "none" means the archive has not changed the package since the release.

| Package | Pin | Release version | Component | Newest in updates | Installed by |
|---|---|---|---|---|---|
| `nodejs` | `22.22.*` | `22.22.1+dfsg+~cs22.19.15-1ubuntu1` | universe | none | `ci.yml`, `pr-ci.yml`, `pages.yml`, `Dockerfile` |
| `npm` | `9.2.*` | `9.2.0~ds3-1` | universe | none | `ci.yml`, `pr-ci.yml`, `Dockerfile` |
| `python3` | `3.14.*` | `3.14.3-0ubuntu2` | main | none | `ci.yml`, `pr-ci.yml`, `pages.yml` |
| `python3.14` | `3.14.*` | `3.14.4-1` | main | `3.14.4-1ubuntu0.2` | `ci.yml`, `pr-ci.yml`, `pages.yml` |
| `python3.14-minimal` | `3.14.*` | `3.14.4-1` | main | `3.14.4-1ubuntu0.2` | `ci.yml`, `pr-ci.yml`, `pages.yml` |
| `libpython3.14-minimal` | `3.14.*` | `3.14.4-1` | main | `3.14.4-1ubuntu0.2` | `ci.yml`, `pr-ci.yml`, `pages.yml` |
| `libpython3.14-stdlib` | `3.14.*` | `3.14.4-1` | main | `3.14.4-1ubuntu0.2` | `ci.yml`, `pr-ci.yml`, `pages.yml` |
| `python3-venv` | `3.14.*` | `3.14.3-0ubuntu2` | universe | none | `ci.yml`, `pr-ci.yml`, `pages.yml` |
| `python3.14-venv` | `3.14.*` | `3.14.4-1` | universe | `3.14.4-1ubuntu0.2` | `ci.yml`, `pr-ci.yml`, `pages.yml` |

The pin matches the major and minor version of the "Release version" column; apt picks the newest version that matches. The part after the last hyphen is the Ubuntu revision. Updates in `-updates` and `-security` change that part: for these packages in 24.04, over two and a half years, only the revision changed (`python3.12` 3.12.3-1 to 3.12.3-1ubuntu0.17, `rustc` 1.75.0 revision 7 to 7.4), and in 26.04 so far `python3.14` went from 3.14.4-1 to 3.14.4-1ubuntu0.2. The part before the hyphen is the upstream version, and for these packages it has not changed. That is what has been observed, not a promise: other packages do get new upstream versions in updates (OpenJDK 21.0.3 to 21.0.13.1 in 24.04, `golang-1.26-go` 1.26.0 to 1.26.8 in 26.04).

`python3`, `rustc`, `cargo`, `rustfmt` and `rust-clippy` hold no program themselves: they depend on the package that does (`python3.14`, `rustc-1.93`, `cargo-1.93`, `rustfmt-1.93`, `rust-1.93-clippy`). Those are pinned to the same major.minor, so the pin follows the program and not only the name. `nodejs` holds its program itself.

## The container image

The Dockerfile starts from `ubuntu:latest` pinned by digest (the same image as `ubuntu:26.04`) and Dependabot's `docker` ecosystem moves the digest. It installs Node and npm with the same major.minor pins as the workflows and runs `apt-get update && apt-get upgrade -y` first, so an image build takes the updates and security fixes the archive holds at that moment. Like the workflows, the image takes patch releases and security revisions within the pinned major.minor.

## How Ubuntu changes a release

1. **A release is fixed when it ships.** The pocket `resolute` does not change after the release (its Release file is dated 23 April 2026). Anything newer is published in `resolute-updates` or `resolute-security`, and a pinned version stays installable from `resolute`.
2. **What is allowed into `-updates`.** Ubuntu's Stable Release Update rules ([Requirements](https://ubuntu.com/project/docs/SRU/reference/requirements)) allow updates for high-impact bugs: severe regressions, loss of user data, and packages that stop working because their environment changed. A few safe cases are added, such as an obviously safe patch to an application. New upstream versions with new features are not updated; a backport is requested instead. A new upstream microrelease (a bug-fix release such as 3.14.3 to 3.14.4) is acceptable when all of its changes qualify.
3. **Security fixes are a separate track** run by Ubuntu's security team and published in `-security`. They are outside the SRU process.
4. **Main and Universe.** Packages in Main get standard security maintenance, for 26.04 until May 2031. Security coverage for Universe comes through Expanded Security Maintenance with Ubuntu Pro, until May 2036 ([Ubuntu release cycle](https://ubuntu.com/about/release-cycle)). The "Component" column says which packages here are Universe. Universe packages are not all left without updates: in 24.04 `python3-pip`, `python3-venv`, `rustfmt` and `rust-clippy` received them, while `nodejs`, `npm` and `pipx` received none.
5. **Rust is delivered as versioned packages.** `rustc` is a thin package for the default version (1.93 on 26.04). Ubuntu lists 1.91, 1.92 and 1.93 as available on 26.04 ([Available Rust versions](https://ubuntu.com/developers/docs/reference/availability/rust)). A newer compiler arrives as a new package name (`rustc-1.9x`), not as a new version of `rustc`.

What that looks like in practice, read from the archive on 2026-11-30:

| Release | Package | Release version | In updates and security |
|---|---|---|---|
| 26.04 (7 months old) | python3.14 | 3.14.4-1 | 3.14.4-1ubuntu0.2: the same upstream version with a security revision |
| 26.04 | everything else in the table | see above | none |
| 24.04 (2.5 years old) | python3 | 3.12.3-0ubuntu1 | 3.12.3-0ubuntu2.1: the same upstream version |
| 24.04 | python3-pip | 24.0+dfsg-1ubuntu1 | 24.0+dfsg-1ubuntu1.3: the same upstream version |
| 24.04 | rustc, cargo, rustfmt, rust-clippy | 1.75.0+dfsg0ubuntu1-0ubuntu7 | 1.75.0+dfsg0ubuntu1-0ubuntu7.4: the same upstream version |
| 24.04 | nodejs, npm, pipx | 18.19.1+dfsg-6ubuntu5, 9.2.0~ds1-2, 1.4.3-1 | no update at all |

So within a release the upstream version of these packages does not change. What arrives is a new Ubuntu revision (`ubuntu0.2`, `ubuntu1.3`, `0ubuntu7.4`) with security and bug fixes. Packages that only Universe covers, such as Node.js and npm, may get nothing.

## What a pin means here

- A pin holds the major and minor version. A newer patch release or Ubuntu revision, such as `python3.14` 3.14.4-1ubuntu0.2, is taken automatically; a new minor version is not, and the install fails if the archive no longer has the pinned one.
- The packages the pinned ones depend on are not pinned (libraries, the C library, OpenSSL). They follow the archive, including its security updates.

## Changing a version

- **Within 26.04.** Look up the version, change the pin in every `apt-get install` command that names the package (workflows and Dockerfile) and in the table above, in the same pull request. Packages that Ubuntu builds together are changed together: the whole `python3.14` family (`python3.14`, `python3.14-minimal`, `libpython3.14-minimal`, `libpython3.14-stdlib`, `python3.14-venv`) takes the same pin, and so do `rustc-1.93`, `cargo-1.93`, `rustfmt-1.93` and `rust-1.93-clippy`; a pin on only one of them makes `apt-get install` fail. The version is on `https://packages.ubuntu.com/resolute-updates/<package>` (or `resolute-security`), in `apt-cache policy <package>` on a 26.04 machine, or in `http://archive.ubuntu.com/ubuntu/dists/resolute-updates/<main|universe>/binary-amd64/Packages.gz`.
- **A new release.** When GitHub moves `ubuntu-latest` to the next LTS, the pinned versions do not exist there and `apt-get install` fails. That failure is the signal. Look up the versions in the new release the same way, change the pins and this page.
- Nothing checks the pins automatically. `apt-get install -s package=22.22.*` shows whether a pin still matches.
