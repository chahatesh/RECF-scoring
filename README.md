# FieldDesk

FieldDesk is a free, open-source scoring desk for RECF Engage and Achieve robotics matches. Use it to score practice runs, schedule a competition, or share results and rankings with teams.

[Star the repository on GitHub](https://github.com/chahatesh/RECF-scoring).

## Run locally

Install Node.js 22 or later, then clone and start the app.

```sh
git clone https://github.com/chahatesh/RECF-scoring.git
cd RECF-scoring
npm ci
npm start
```

Open [http://localhost:8080](http://localhost:8080). For a local test of phone pairing or participant links, set `FIELDDESK_DEV=1` before starting the app. This keeps sharing sessions in memory until the server restarts. In PowerShell, run the following commands.

```powershell
$env:FIELDDESK_DEV = '1'
npm start
```

## Contribute

1. [Fork the repository](https://github.com/chahatesh/RECF-scoring/fork) and create a branch in your fork.
2. Make your change and run `npm test`.
3. [Open a pull request](https://github.com/chahatesh/RECF-scoring/compare) against `chahatesh/RECF-scoring:main`. Tell reviewers what changed and how you checked it.

## License

The original FieldDesk code is released under the [MIT License](LICENSE). The bundled Barlow font is under the [SIL Open Font License](dist/assets/barlow-ofl.txt). Competition names, marks, and field images remain subject to their rights holders’ terms.
