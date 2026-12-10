# Le Grand Cirque

A personal flight logbook that you host yourself: one logbook per traveler, a
passport that fills up with stamps, a map of every route, stats, achievements
to unlock, and each year a recap to watch, export as a video and print as a
photo book.

- **Your data stays with you**: in your own **private** GitHub repository.
  This repository holds only the code, with no data at all.
- Free: the site is hosted by GitHub Pages.
- On a computer and on a phone, where it installs like an app.
- To try it without installing anything: open your site with `?demo=1` at the
  end of the address (two made-up sample logbooks, nothing is saved).

License: personal and non-commercial use only (see [LICENSE.md](LICENSE.md)).

## Set up your logbook (about 15 minutes)

You need a GitHub account (free): https://github.com/signup

### 1. Your copy of the site

1. On the page of this repository, click **Use this template**, then
   **Create a new repository**.
2. Give it a name (for example `flight-logbook`) and leave it **Public**: this is
   needed for GitHub Pages to host it for free. It will never hold your data.
3. In your new copy: **Settings** > **Pages** > *Build and deployment*:
   *Source* = **Deploy from a branch**, *Branch* = **main** and **/ (root)**,
   then **Save**.
4. One or two minutes later, your site is online at
   `https://<your-account>.github.io/<repository-name>/` (the address shows at
   the top of the **Settings** > **Pages** page).

### 2. Your data repository (private)

1. Create a new repository: https://github.com/new
2. Name: for example `flight-logbook-data`. Choose **Private**. Check
   **Add a README file** (the repository must not be completely empty).
3. **Create repository**.

### 3. Your access key

This key lets the site read and write your data, and only that data.

1. Open https://github.com/settings/personal-access-tokens/new
2. **Token name**: for example `Flight logbook`. **Expiration**: your choice
   (with no expiration, you will never have to paste it again).
3. **Repository access**: **Only select repositories**, then choose **your
   data repository only**.
4. **Permissions** > **Repository permissions** > **Contents**:
   **Read and write**. Do not change anything else.
5. **Generate token**, then copy the key (it starts with `github_pat_`).

**Never paste this key into a file, a message or a commit.** It goes only into
the site, which keeps it in the browser of the device.

### 4. The first launch

1. Open your site. Enter your data repository as
   `your-account/flight-logbook-data`, paste the key, then **Connect**.
2. The site asks **who travels**: choose the number of people, then for each one
   a first name and "he" or "she". The site creates an empty logbook for each person.
3. You are ready: **+ Add a flight**.

On each other device (phone, tablet…), open the same address and paste the
same key. On a phone, in the browser menu, choose **Install app** or **Add to
Home screen**.

Later, use menu ☰ > **Travelers…** to add someone or change a first name.

## It is your logbook: change what you want

All the choices in this site (the look, the colors, the texts, the informal
tone, the stats, the achievements and their rules, the recap, the language…)
are the choices of the person who wrote it for their family. They are only
starting settings. **Your copy belongs to you: take the code and change it
as you like** if these choices do not suit you. Add, remove, rewrite: only
commercial use is excluded by the license.

The easiest way is to do it with an AI assistant (next section): tell it what
you want to change, it knows the code.

Only one thing to keep in mind: the further your copy moves away from this
template, the harder it will be to get its new features. Your assistant keeps
the list of your changes in `MY-CHOICES.md`, which makes these updates easier.

## With an AI assistant (Claude or another one)

Clone your copy of the site to your computer and open the folder with your
assistant. The file [CLAUDE.md](CLAUDE.md) explains the project, its rules
and its tests to the assistant; the [technical guide](docs/GUIDE.md) describes
the code and the data format.

## Get new features

Your copy does not update itself. To get the improvements from this
repository, ask your assistant ("get the new features from the template"),
or do it by hand:

```bash
git remote add template <address of this repository>
git fetch template
git merge template/main --allow-unrelated-histories
```

Then test (`node tests/verifier.mjs`) and publish.

## If something goes wrong

- **"The access key was refused"**: the key has expired or was deleted; create
  a new key (step 3), then menu ☰ > **Disconnect this device**, and paste
  the new key.
- **"Repository or file not found"**: check the name of the data repository,
  and that the key has access to this repository.
- **Lost device**: delete its key at
  https://github.com/settings/personal-access-tokens and create a new one.
