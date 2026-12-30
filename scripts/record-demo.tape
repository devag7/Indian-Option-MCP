# Records the README clip: one question typed into Claude Code, answered from the live NSE option chain.
#
# Run it only during NSE market hours (09:15 to 15:30 IST, Monday to Friday), on a machine where
# Claude Code is signed in and nseindia.com opens. Outside those hours the answer comes from the
# previous session's archive file, which is not what the clip is meant to show.
#
#   brew install vhs
#   vhs scripts/record-demo.tape
#
# It writes docs/demo.gif in real time, with no cuts and no speed-up. Watch it once before using it:
# the answer should name the expiry, the max pain strike and an IST time from today's session.
# Then uncomment the clip line near the top of README.md and put that date and time in its alt text.

Output docs/demo.gif

Set Shell "bash"
Set FontSize 22
Set Width 1400
Set Height 720
Set Padding 24
Set Theme "Catppuccin Mocha"
Set TypingSpeed 45ms

Hide
Type "export PS1='> ' && clear"
Enter
Show

Type `claude -p "nifty ka max pain kya hai is expiry ka" --mcp-config scripts/demo-mcp.json --strict-mcp-config --allowedTools "mcp__indian-options"`
Sleep 400ms
Enter
Wait+Line@90s />\s*$/
Sleep 4s
