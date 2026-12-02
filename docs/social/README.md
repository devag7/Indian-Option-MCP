# Social preview / README image

`card.html` is the source of `docs/demo.png` (README hero and GitHub social preview, 1280x640 shown, rendered at 2x).
The numbers in it are copied from real tool output; when you refresh them, take them from one live run of
`get_option_chain` and `historical_volatility` and update the timestamp line.

Render (macOS, Google Chrome):

```bash
cd docs/social
"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --headless=new --disable-gpu \
  --hide-scrollbars --force-device-scale-factor=2 --window-size=1280,640 \
  --screenshot=../demo.png "file://$PWD/card.html"
```

GitHub's social preview limit is 1 MB; check `ls -l ../demo.png` after rendering.

Fonts: Geist and Geist Mono (SIL Open Font License, see `fonts/Geist-OFL.txt`).
