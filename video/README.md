# The demo video

The demo is written as code. `film.py` writes one HTML page, and [HyperFrames](https://github.com/heygen-com/hyperframes) renders that page to an MP4.

```
python film.py
cd film && npx hyperframes@0.10.60 render --workers 1 --quality high --output ../film.mp4
cd .. && bash mix.sh film.mp4 brownout-demo.mp4
```

The recordings, page captures, voice and music are not in the repository, so `film.py` alone does not render. This folder shows what each scene says and where its facts come from: see [SCRIPT.md](SCRIPT.md).

- **Voice and music:** ElevenLabs (AI voice "Sridhar", generated music).
- **Script and page:** written with Claude Code, reviewed with Gemini.
- **Terminal windows:** screen recordings of real runs. Tirion's window is sped up 13 times, and the build part of the kill test 9 times.
- **GitHub pages:** screenshots of the real public pages. Two pull request pages are shown in two parts, the header and a part further down.
- **Log lines, cards and tables:** drawn from the files named in the script.
