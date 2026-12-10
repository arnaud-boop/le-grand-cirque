# Le Grand Cirque: instructions for the assistant

This repository is the code of a personal flight logbook, published by GitHub
Pages. The user's data is **never** here: it lives in the user's private GitHub
repository, which the site reads and writes from the browser with an access key.

Read [README.md](README.md) (setup) and [docs/GUIDE.md](docs/GUIDE.md)
(code, data format, tests) first.

## This copy belongs to the user

This site started as a shared template. All its choices (look, colors, texts,
informal tone, language, stats, achievements and their rules, recap, code
organization…) are those of its first author, for their family: **they are
starting settings, not constraints.** The user is free to take the code and
change it as they like if these choices do not suit them.

- Help them change what they want, without discouraging them in the name of the
  original template.
- Only the rules in the next section must be kept, because they protect the
  user's data; and the license excludes commercial use (see LICENSE.md).
- Keep `MY-CHOICES.md` up to date (create it at the first change): one line per
  change the user wanted, with the date, the what and the why. It is used to get
  new features from the template without overwriting the user's choices.
- If a change makes template updates difficult, tell the user in one sentence,
  then do what they decide.

## Rules that protect the user's data

- **Never any personal data in this repository**, which is public: no flights,
  no photos, no first names, no address. The only data here is the made-up
  sample logbooks in `demo/`, built by `node demo/fabriquer.mjs`.
- **Never any key or secret** in a file or a commit. If the user pastes one in
  the conversation, do not write it anywhere and advise them to replace it.
- The data stays in the user's private repository; the site must not send
  anything elsewhere unless the user asked for it.

## Project good practices (can be changed with the user)

- At each code change: change the version number in `index.html`
  (`app-version` tag) **and** in `version.txt`, otherwise phones keep the old
  version. Then run `node tests/verifier.mjs`, which must say "All good."
  before the commit.
- The code is JavaScript with no framework and no build step: what is in the
  repository is what the browser runs.
- The files in `lib/` are copies of libraries (see `lib/README.md`): replace
  them only to change version.
- The interface is in English and addresses the user as "you", in an informal
  and plain tone, as a start.
- The conditions of the mystery achievements are hidden on purpose: do not
  reveal them, unless the user asks.

## Common tasks

- **Try the site locally**: `python3 tests/fake_github.py . demo 8765`, then
  `http://localhost:8765/?demo=1`.
- **Test with the user's data**: `node tests/verifier.mjs <copy of their data
  repository>`. The test works on a temporary copy and never changes the given
  folder.
- **Check the format of their data**: `node tests/donnees.mjs <folder>`.
- **Get new features from the template**: add the template repository as a
  remote (`git remote add template <address>`), `git fetch template`, merge
  `template/main` (`--allow-unrelated-histories` the first time). If there is a
  conflict, keep the choices listed in `MY-CHOICES.md`, ask about the rest,
  test, then let the user publish.
- **Add a traveler**: menu ☰ > Travelers… in the site, or one line in
  `config.json` of the data repository and an empty logbook file (see
  docs/GUIDE.md, section 5).
