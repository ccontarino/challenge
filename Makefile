.PHONY: up down reset logs ps test demo chaos chaos-full seed sim e2e \
        local-up local-down test-local demo-local chaos-local e2e-local

TOOLS = docker compose run --rm tools

## Con Docker ────────────────────────────────────────────────────────────
up:            ## Levanta todo (http://localhost:3000)
	docker compose up -d --build
	@echo "Listo: http://localhost:3000"

down:          ## Detiene todo
	docker compose down

reset:         ## Detiene todo y borra los datos
	docker compose down -v

logs:
	docker compose logs -f --tail=50 api worker monitor

ps:
	docker compose ps

seed:          ## Vuelve a sembrar los datos (borra órdenes y bitácora)
	$(TOOLS) node --import tsx src/db/seed.ts

test:          ## Pruebas unitarias de backend y frontend
	$(TOOLS) sh -c "npm test && cd /app/frontend && npm test"

demo:          ## Recorrido feliz con datos sembrados
	$(TOOLS) node --import tsx src/chaos/demo.ts

chaos:         ## Provoca las 8 fallas y verifica el resultado (~6 min)
	$(TOOLS) node --import tsx src/chaos/chaos.ts $(if $(ONLY),--only $(ONLY))

chaos-full:    ## Igual, con el monitor detenido 10 min como pide el enunciado
	$(TOOLS) env CHAOS_MONITOR_DOWN_S=600 node --import tsx src/chaos/chaos.ts $(if $(ONLY),--only $(ONLY))

sim:           ## Ej.: make sim ARGS="--store AR-001 --orders 20 --dup 10 --burst"
	$(TOOLS) node --import tsx src/sim/simulator.ts --api http://api:3000 $(ARGS)

e2e:           ## 13 pruebas de punta a punta en Chromium (Playwright, en contenedor; ~2 min)
	docker compose run --rm e2e

## Sin Docker (Postgres y Redis nativos) ───────────────────────────────────
local-up:
	cd backend && npm install && npm run migrate && node --import tsx src/db/seed.ts --if-empty
	cd frontend && npm install && npm run build
	scripts/local.sh up

local-down:
	scripts/local.sh down

test-local:
	cd backend && npm test
	cd frontend && npm test

demo-local:
	cd backend && npm run demo

e2e-local:     ## Igual, con Playwright en el host (E2E_OFFLINE_S=10 para acortar el corte de red)
	cd e2e && npm ci && npx playwright install chromium && npx playwright test

chaos-local:
	cd backend && CHAOS_CTL=local npm run chaos -- $(if $(ONLY),--only $(ONLY))
