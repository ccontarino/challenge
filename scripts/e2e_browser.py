"""Prueba de punta a punta en un navegador real (opcional, necesita Chrome y
`pip install playwright`). Cubre lo que make chaos no puede ver desde Node:
dos pestañas, una sola alarma, aceptar a la vez y corte de red de la terminal.

    python3 scripts/e2e_browser.py [--offline-s 60] [--chrome /usr/bin/google-chrome]
"""
import argparse, asyncio, json, subprocess, sys, time, urllib.request
from playwright.async_api import async_playwright

ap = argparse.ArgumentParser()
ap.add_argument('--base', default='http://localhost:3000')
ap.add_argument('--store', default='AR-001')
ap.add_argument('--offline-s', type=int, default=60)
ap.add_argument('--chrome', default=None)
ap.add_argument('--shots', default=None, help='carpeta donde guardar capturas')
args = ap.parse_args()

def sim(*extra):
    out = subprocess.run(['npx', 'tsx', 'src/sim/simulator.ts', '--api', args.base, '--store', args.store, '--quiet', *extra],
                         cwd='backend', capture_output=True, text=True, check=True)
    return json.loads(out.stdout.strip().splitlines()[-1])

ok = True
def check(name, cond, detail=''):
    global ok
    ok &= bool(cond)
    print(f"{'PASA ' if cond else 'FALLA'} {name}{(': ' + detail) if detail else ''}")

async def board_ids(page, col):
    return await page.eval_on_selector_all(f'.col-{col} .ticket-code', 'els => els.map(e => e.textContent)')

async def main():
    async with async_playwright() as p:
        launch = dict(args=['--autoplay-policy=no-user-gesture-required'])
        if args.chrome: launch['executable_path'] = args.chrome
        browser = await p.chromium.launch(**launch)
        ctx = await browser.new_context(viewport={'width': 1280, 'height': 860})
        # Contamos cuántas veces suena la alarma en cada pestaña.
        await ctx.add_init_script("""
          window.__rings = 0;
          const orig = AudioContext.prototype.createOscillator;
          AudioContext.prototype.createOscillator = function() { window.__rings++; return orig.call(this); };
        """)
        url = f"{args.base}/#/terminal/{args.store}"
        a = await ctx.new_page(); await a.goto(url)
        b = await ctx.new_page(); await b.goto(url)
        await asyncio.sleep(3)

        # Limpia órdenes nuevas viejas para medir solo lo de esta prueba.
        sim('--orders', '1', '--prefix', 'e2e')
        await asyncio.sleep(1.5)
        new_a, new_b = await board_ids(a, 'new'), await board_ids(b, 'new')
        check('las dos pestañas ven la misma orden nueva', set(new_a) == set(new_b) and len(new_a) >= 1, f'{new_a} / {new_b}')

        await asyncio.sleep(5)
        for name, pg in (('A', a), ('B', b)):
            print('   ', name, await pg.eval_on_selector_all('.banner', 'els => els.map(e => e.textContent)'))
        ra, rb = await a.evaluate('window.__rings'), await b.evaluate('window.__rings')
        check('suena una sola pestaña', (ra > 0) != (rb > 0), f'osciladores A={ra} B={rb}')
        follower = b if ra > 0 else a
        check('la otra pestaña dice dónde suena', await follower.locator('text=la alarma suena allá').count() == 1)

        # Las dos aceptan la misma orden a la vez.
        target = new_a[0]
        # Clic por JS en ambas a la vez: con un clic "humano" la segunda pestaña
        # ya vería el botón desaparecer, que es justo lo que queremos forzar.
        js = '''code => [...document.querySelectorAll('.col-new article')]
                   .find(t => t.querySelector('.ticket-code').textContent === code)
                   .querySelector('button.primary').click()'''
        await asyncio.gather(a.evaluate(js, target), b.evaluate(js, target))
        await asyncio.sleep(1.5)
        cook_a, cook_b = await board_ids(a, 'cooking'), await board_ids(b, 'cooking')
        check('la orden quedó aceptada una vez en ambas pestañas', cook_a.count(target) == 1 and cook_b.count(target) == 1)
        errors = await a.locator('.toast.error').count() + await b.locator('.toast.error').count()
        check('ninguna pestaña muestra un error confuso', errors == 0)
        if args.shots: await a.screenshot(path=f'{args.shots}/terminal-dos-pestanas.png', full_page=True)

        # Corte de red.
        await ctx.set_offline(True)
        await asyncio.sleep(3)
        check('la terminal muestra que está sin conexión', await a.locator('.banner.offline').count() == 1)
        if args.shots: await a.screenshot(path=f'{args.shots}/terminal-sin-red.png')
        before = set(await board_ids(a, 'new'))
        r = sim('--orders', '3', '--prefix', 'e2e', '--rate', '5')
        await asyncio.sleep(max(0, args.offline_s - 3))
        await ctx.set_offline(False)
        await asyncio.sleep(6)
        after_a = await board_ids(a, 'new')
        added = [x for x in after_a if x not in before]
        check(f'tras {args.offline_s} s sin red llegan las 3 órdenes, sin duplicados', len(added) == 3 and len(after_a) == len(set(after_a)), f'nuevas={added}')
        check('la terminal vuelve a estar en línea', await a.locator('.banner.offline').count() == 0)
        await browser.close()

asyncio.run(main())
sys.exit(0 if ok else 1)
