"""
One-time Turbo Search login for the penny agent (Discord sign-in).

Run on your Mac:
    python3 -m pip install playwright
    python3 -m playwright install chromium
    python3 save_login.py

A browser window opens. Sign into Turbo Search with Discord as usual, wait until
you see your Turbo home page, then come back here and press Enter. The saved
Turbo login is copied to your clipboard: paste it into the GitHub secret
TURBO_STORAGE_STATE. Discord's own cookies are left out, so the secret can only
open Turbo Search, not your Discord account.
"""
import json
import subprocess
from playwright.sync_api import sync_playwright

URL = "https://www.turbosearch.com"
DROP = ("discord.com", "discord.gg", "discordapp.com", "discordapp.net")

with sync_playwright() as p:
    browser = p.chromium.launch(headless=False)
    context = browser.new_context(viewport={"width": 1300, "height": 900})
    page = context.new_page()
    page.goto(URL)
    input("\nSign in with Discord in the browser window. When you see your Turbo home page, press Enter here... ")
    state = context.storage_state()
    browser.close()

state["cookies"] = [c for c in state["cookies"] if not c["domain"].lstrip(".").endswith(DROP)]
state["origins"] = [o for o in state["origins"] if not any(d in o["origin"] for d in DROP)]
text = json.dumps(state)

with open("turbo.json", "w") as f:
    f.write(text)
try:
    subprocess.run("pbcopy", input=text.encode(), check=True)
    print(f"\nSaved {len(state['cookies'])} Turbo cookies to turbo.json and copied them to your clipboard.")
except Exception:
    print(f"\nSaved {len(state['cookies'])} Turbo cookies to turbo.json (open it and copy everything).")
print("Next: GitHub repo > Settings > Secrets and variables > Actions > TURBO_STORAGE_STATE > paste > Save.")
print("Then delete turbo.json from your Mac (it's a login key).")
