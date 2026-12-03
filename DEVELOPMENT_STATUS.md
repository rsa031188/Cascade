# CASCADE — estado do desenvolvimento

Atualizado em 1º de dezembro de 2026. Este documento descreve somente a cópia local na branch `feat/tree-navigation-plan-limits`; não significa que exista commit ou publicação no GitHub.

## Implementado nesta etapa

- Preferência de orientação vertical/horizontal por usuário autenticado, persistida no perfil e aplicada sem modificar a árvore compartilhada.
- Controles de zoom, Fit e centralização; navegação por pan com Espaço ou botão do meio; escala do canvas persistida localmente.
- Corrigido o carregamento de escala inicial quando não há valor no armazenamento local (`Number(null)`); escala mínima reduzida a 1% para permitir enquadrar árvores extensas. A dica do Fit avisa que uma árvore grande pode ficar minúscula.
- Barra de navegação do canvas ancorada à viewport, não à largura rolável da árvore; permanece acessível em tela móvel mesmo após rolar horizontalmente.
- Acrescentado botão visível para fechar o menu lateral móvel, que antes não oferecia um controle interno de fechamento.
- Renderização de conexões otimizada para buscar uma vez o conjunto de nós por título e criação dos nós superiores em `DocumentFragment`.
- Limites Free configuráveis na tabela `plan_limits`, com defaults propostos de 1 workspace por proprietário, 5 projetos por workspace e 3 colaboradores por workspace. Administradores globais podem consultar/configurar por `/api/admin/free-limits`; o cliente autenticado consulta `/api/limits`.
- Enforcement no servidor para criação/duplicação de workspaces, crescimento de projetos via salvamento/restauração/duplicação e adição de membros/convites. Excesso responde `403` com `code: FREE_LIMIT_REACHED`, recurso, teto e mensagem.
- Limites não apagam dados nem restringem leitura. Workspaces acima do teto podem continuar sendo editados sem aumentar a quantidade de projetos; remoções continuam permitidas. O limite de workspace não pode ser configurado abaixo de 1 porque o cadastro cria automaticamente um workspace pessoal.
- O compartilhamento atual é por workspace, não por projeto. Por isso, o limite de colaboradores é agregado por workspace até existir modelagem de compartilhamento por projeto; esta diferença está documentada.
- Testes incluem autorização de configuração, limite de workspace/projeto/colaborador, falha de duplicação que excederia limite, preservação/leitura/edição acima da cota, isolamento por IDs de outro workspace, migração de schema legado preservando state/IDs e dois membros do mesmo workspace lendo a mesma árvore com preferências vertical/horizontal independentes.
- A implementação inicial de multi-tenancy, portal institucional e Superadmin está registrada em `docs/MULTITENANCY_SUPERADMIN_PLAN.md`; pagamentos/checkout permanecem ausentes por falta de decisão comercial e provedor.

## Verificações realizadas

- `npm ci` — concluído com sucesso.
- `node --check server.js`, `node --check tests/server.test.js` e `node --check` do JavaScript inline de `index.html` — passaram.
- `npm test` — última execução após as correções: 3/3 testes passaram, incluindo limites por plano, papéis editor/reader, isolamento, suspensão, MFA TOTP e bloqueio do bypass global de cotas.
- `git diff --check` — passou.
- Playwright com Chromium em 1280×800 e 375×812, com árvore sintética de 325 caixas e 300 segmentos curvos: controles dentro do viewport; switch alternou orientação e a comparação via API mostrou state da árvore idêntico; quatro alternâncias de tema mantiveram rótulo visível e `aria-label` sincronizados; Fit/zoom/centro e pan alteraram escala/scroll; preferência de zoom sobreviveu ao reload; linhas da árvore continuaram marcadas como arrastáveis; zero erros JavaScript.
- Fit enquadrou a estrutura sintética até 1%; as caixas ficam praticamente ilegíveis nessa visão panorâmica extrema e devem ser ampliadas pelo usuário. A interface comunica esse comportamento na dica.
- Dados de inspeção visual são sintéticos e estavam em SQLite temporário descartável; não representam dados de usuários do produto. Capturas finais em `/tmp/cascade-final-desktop.png`, `/tmp/cascade-final-mobile.png`, `/tmp/cascade-fit-desktop.png` e `/tmp/cascade-fit-mobile.png`.
- Benchmark Playwright final, Chromium desktop 1280×800, árvore sintética balanceada em DB temporário: 325 nós — 652,1 ms, 1 caminho SVG de conectores, heap reportado ~4,4 MB; 1.000 — 1.526,8 ms, 1 caminho, ~8,5 MB; 5.000 — 8.021,6 ms, 1 caminho, ~13,9 MB. A espera mede até nós e primeiro caminho de conexão estarem no DOM; heap é a métrica aproximada exposta pelo Chromium. Foi uma única passagem por tamanho, portanto indicativa, não benchmark estatístico.
- Drag-and-drop real do Playwright em 325 nós levou 1.054,8 ms e confirmou mudança no pai/posição do nó. A instrumentação encontrou e a correção removeu a propagação de `dragstart` que fazia ancestrais sobrescreverem o payload com o ID da raiz.
- Em 768×1024, 820×900 e 821×900, largura documental foi igual à viewport; canvas, ferramentas e controle de layout permaneceram visíveis. Isso é Chromium automatizado, não teste em aparelho físico/tablet.
- A medição encontrou custo alto no autosize de várias caixas; agora alturas são lidas/escritas em lote para evitar alternância de layout por textarea.

## Alterações locais

- Modificados nesta cópia: `index.html`, `server.js`, `schema.sql`, `tests/server.test.js`.
- Criados nesta cópia: `DEVELOPMENT_STATUS.md`, `docs/MULTITENANCY_SUPERADMIN_PLAN.md`, `tests/tree-performance-qa.py`, `organization.html`, `superadmin.html`.
- Nenhum preço, checkout ou cobrança foi criado. Nenhuma entidade institucional/tenant foi ativada.

## Distribuição desta cópia

Um ZIP novo deve ser gerado após as verificações finais, sem `.git`, `node_modules/`, caches Python nem arquivos SQLite/WAL/SHM. Os benchmarks usaram DB temporário descartável e não abriram nem alteraram `data/cascade.sqlite`.

## Pendências antes de uma eventual publicação

- Definir um canal de upgrade real antes de exibir opção clicável de upgrade; atualmente o texto de limite é informativo e não há cobrança.
- Completar revisão da matriz de autorização por endpoint e UI de gestão de papéis/owner/equipes; as telas atuais são base inicial, não portal institucional completo.
- O benchmark é sintético, uma passagem por dimensão e desktop Chromium; não inclui aparelhos físicos, concorrência ou perfis reais de conteúdo.
- Não houve commit nem envio/publicação no GitHub nesta continuação.

## Continuação local — organizações e administração (1º de dezembro de 2026)

- Migração aditiva para organização nullable em workspaces pessoais; tabelas novas para organizações/membros/convites, departamentos/equipes, catálogo de planos, assinaturas manuais, upgrade requests, auditoria e sessões Superadmin.
- Criada autorização centralizada para membros de organização e escopo de workspace, sem bypass global do admin nas rotas do cliente. Workspaces pessoais legados mantêm IDs e state sem atribuição automática a organização.
- `/organization` fornece portal institucional básico; `/superadmin` separa sessão/cookie da área cliente, exige TOTP antes de operações globais e permite configurar planos sem preços, ver organizações/auditoria e resolver upgrades manualmente sem pagamento.
- Testes de integração ampliados: cookie cliente/Superadmin separado, MFA inicial e throttling após cinco tentativas inválidas, migração legado, limites Free/Enterprise em criação, duplicação, salvamento, restauração e convites, editor lê/escreve, reader só lê, bloqueio de tenant suspenso, isolamento entre tenants e upgrade manual sem pagamento.
- Correções de segurança verificadas: aceitação de convite usa limite efetivo do plano sem bypass por papel global; convites de organização contam membros e convites ativos; gestão de tenant suspenso retorna bloqueio, mantendo leituras de convites permitidas.
- Benchmark final atualizado em 1º de dezembro de 2026: 325/1.000/5.000 nós renderizados em ~0,65/1,53/8,02 s; 1 caminho SVG em cada caso; drag validado em 325 nós; breakpoints 768, 820 e 821 px aprovados. A otimização em lote de textarea foi aplicada após a primeira rodada lenta de 5.000 nós.
- Migração legada adiciona `organization_id` nullable e preserva state/IDs; testes usam DBs temporários. As últimas verificações finais de sintaxe e diff devem ser repetidas após a documentação.
- Pagamentos, preços, modelos comerciais, MFA para clientes, deployment Superadmin em host/serviço separado, revisão exaustiva de segurança empresarial, recuperação/escala distribuída do rate limit, dashboards financeiros, relatórios, retenção automática e completude de interfaces continuam pendentes.


## Continuação — UX, Enterprise, sessão e open source (3 de dezembro de 2026)

- Horizontal: cada nó flexível alinha verticalmente o cartão na metade da pilha de filhos diretos; os conectores usam os centros reais dos cartões. IDs, estrutura JSON e dados existentes não mudam.
- Zoom: inicia em 100% em cada carregamento; botões e roda variam 10 pontos percentuais; o campo percentual aceita entrada manual entre 1% e 200%. O valor de zoom anterior não é reaproveitado.
- Enterprise: schema semeia e a migração aditiva única atualiza limites `null` no catálogo para workspaces de organização, projetos por workspace e colaboradores (sem alterar dados de usuário/workspace); mudanças administrativas posteriores não são sobrescritas a cada inicialização. O backend trata `null` como ilimitado em criação, duplicação, salvamento/restauração, membros e convites; equipes e acréscimos de membros às equipes não têm teto separado no modelo atual. Free continua configurável. Nenhuma remoção/limpeza de dados foi feita.
- Sessão: cadastro/login mantêm cookie de navegador temporário por padrão; opção “Keep me signed in” emite cookie persistente por 30 dias. CASCADE não persiste texto de senha. Alteração de senha exige senha atual, grava hash bcrypt, revoga sessões cliente anteriores e renova a sessão ativa.
- Removido apenas o atalho “Institutional portal” do menu; rotas e autorização existentes permanecem. Criada licença MIT em `LICENSE`.
- Escala: hospedagem suportada/documentada continua single-instance Node.js + SQLite WAL em volume persistente. Múltiplas réplicas no mesmo SQLite não são suportadas; produção de maior escala requer migração com preservação de dados para DB compartilhado, store distribuído de sessão/rate-limit e testes de carga/recuperação. Benchmarks prévios medem renderização sintética no browser, não capacidade concorrente do servidor.
- Validação concluída em bancos SQLite temporários: `npm ci` (109 dependências instaladas, 0 vulnerabilidades reportadas pelo npm), `npm test` (3/3 testes passaram, incluindo migração legado, Enterprise ilimitado, cookie lembrado e rotação/revogação de senha); `node --check server.js`, `node --check tests/server.test.js`, parse dos scripts inline e `python3 -m py_compile tests/tree-performance-qa.py` passaram. O banco `data/cascade.sqlite` não foi usado.
- Playwright/Chromium desktop 1280×800: 325/1.000/5.000 nós renderizados até caminho SVG em 671/1.856/7.687 ms, 1 caminho em cada caso; heap estimado ~4,5/7,7/15,4 MB. Drag-and-drop em 325 nós foi confirmado (~1.008 ms). Zoom iniciou 100%, permitiu 130% digitado, incremento 140%, edição após Fit em 85% e retorno a 100% após reload. Layout horizontal mediu diferença vertical de 0 px entre centro do cartão de origem e centro do grupo de filhos. Sem link institucional no menu. Viewports 768×1024, 820×900 e 821×900 sem overflow documental e com ferramentas visíveis.
- Esses resultados são sintéticos, uma passagem por tamanho, e medem UI/renderização no Chromium; não são teste de concorrência, throughput Node, capacidade de hospedagem ou aparelho físico. Nenhum commit, push ou publicação.


## Continuação — migração incremental para React + Vite (3 de dezembro de 2026)

- Foi adicionado React 19 + Vite sem reconstruir a interface do zero. As ilhas React agora controlam o seletor vertical/horizontal e os botões/campo de zoom; a orientação continua salva pela API de preferências já existente, e o zoom continua apenas no canvas do cliente.
- O editor/canvas hierárquico, autosave, drag-and-drop, autenticação, modais e modelo de dados continuam no monólito JavaScript existente. Não afirmar migração integral: esses módulos ainda precisam ser extraídos por fatias e testados.
- O Express mantém as APIs, sessões, autorização e isolamento multi-tenant sem mudança de contrato nesta etapa. Em produção, serve `dist/`; `/legacy` mantém o snapshot anterior e também é fallback seguro se ainda não houver build. Vite de desenvolvimento serve em `5173` e faz proxy para o `PORT` do backend.
- Testes nesta etapa: `npm test` (build Vite + 3/3 testes de integração, com SQLite temporário), `git diff --check`, `node --check server.js` e `node --check tests/server.test.js` passaram. Playwright/Chromium: smoke de 325 nós aprovado em desktop 1280×800, drag-and-drop (~1.029 ms), escala inicial 100%, edição manual 130%, passo +10% (140%), edição depois de Fit (85%), reload em 100%, alinhamento horizontal com desvio vertical de 0 px, sem atalho institucional; larguras 768, 820 e 821 px sem overflow e com controles visíveis. Benchmark e auth usaram somente banco SQLite temporário.
- Nenhum commit, push ou publicação. O banco `data/cascade.sqlite` não foi aberto; `data/cascade.sqlite-shm` já constava modificado no status herdado e foi preservado.


## Continuação — árvore do canvas em React (3 de dezembro de 2026)

- A renderização recursiva de caixas dentro do canvas agora é feita por `src/TreeView.jsx`, montada por portal React em `#cascade`. O formato persistido da árvore e as APIs continuam inalterados. A bridge `window.CASCADE_UI` reutiliza os helpers atuais para autosave, conexões, drag-and-drop, badges, prazos, criação e remoção.
- Permanecem na camada legada a navegação/workspaces, a renderização da sidebar, a maioria dos diálogos e o próprio desenho SVG das conexões; os helpers de dados e interações ainda são imperativos. A migração segue parcial e não equivale a uma reescrita completa.
- Os controles de edição de links e prazos no canvas React ficam desabilitados para `viewer`, alinhando o comportamento somente-leitura.
- Validação desta fatia: `npm test` passou (build Vite e 3/3 testes de integração). Smoke Playwright/Chromium com 325 nós sintéticos e SQLite temporário confirmou renderização, SVG de conexão, drag-and-drop, zoom inicial/manual/por passo/Fit, layout horizontal, responsividade em 768/820/821 px e fluxos React de cadastro/alteração de senha. Renderização observada: 325 nós em 623,8 ms (~9,1 MB heap), 1.000 em 1.654,3 ms (~12,8 MB), 5.000 em 8.194,6 ms (~54,6 MB); drag em 325 nós: 608 ms; alinhamento vertical: 0 px em 325 e <0,01 px em 1.000. Uma passagem por tamanho, portanto indicativa, não benchmark estatístico.
- Nenhum commit, push ou publicação. `data/cascade.sqlite` não foi usado; a alteração preexistente em `data/cascade.sqlite-shm` foi preservada.

## Compatibilidade Hostinger e investigação do 503 (3 de dezembro de 2026)

- `package.json` e `package-lock.json` declaram Node.js `^22.12.0`; `.nvmrc` seleciona Node 22. O Express lê e valida `process.env.PORT`, usa 3000 como fallback e faz bind em `0.0.0.0`. Foi desativado `X-Powered-By`, com assertiva adicionada ao teste de saúde.
- O relatório `docs/HOSTINGER-COMPATIBILITY.md` documenta configuração do painel, build Vite, SQLite/persistência, limites do plano, diagnóstico e achados de segurança com links oficiais da Hostinger. O `.env` do ZIP e os exemplos contêm placeholders; o segredo de produção é curto de propósito para impedir inicialização acidental sem configuração.
- Validação de compatibilidade: `node --check server.js`, `node --check tests/server.test.js`, `node --check vite.config.mjs`, `npm test` (build Vite sem avisos e 3/3 testes de integração) e `git diff --check` passaram. A suíte testa ausência do `X-Powered-By`; os testes de startup usam produção, `PORT` dinâmico e SQLite temporário em `/tmp`. Templates de ambiente foram verificados como placeholders curtos, sem segredo real. O smoke de produção anterior também usou porta injetada e banco temporário. Nenhum teste aponta para `data/cascade.sqlite`.
- A causa específica do 503 real permanece indeterminada sem Runtime logs, Build logs e Resource Usage do Hostinger. NPROC/memória são causas documentadas pela Hostinger, mas não foram confirmadas para este domínio. Solicitar logs com segredos, cookies, dados pessoais e dados do banco removidos.
- Esta cópia já apresentava `data/cascade.sqlite-shm` modificado no status antes desta etapa; foi preservado, sem abrir, restaurar ou modificar banco/sidecar. Nenhum commit, push ou publicação.

## Correção — conectores no layout horizontal (3 de dezembro de 2026)

- Corrigido `paintWires`: o tronco vertical agora liga o centro da mãe ao intervalo completo entre o centro do primeiro e do último filho visível. Antes, o caminho encerrava-se apenas no último filho, deixando o trecho superior do ramo sem ligação contínua quando o cartão da mãe estava centrado no grupo.
- O smoke Playwright valida agora, também com zoom manual de 85%, as coordenadas SVG de saída da mãe e os extremos do tronco em relação aos cartões filhos. Chromium, árvore sintética de 325 nós: desvio 0 px nos três pontos medidos; drag-and-drop e breakpoints 768/820/821 também aprovados.
- `npm test` (build Vite + 3/3 testes de integração) passou antes do smoke; `python3 -m py_compile tests/tree-performance-qa.py` e `git diff --check` passaram. O teste visual/geométrico usou SQLite temporário; banco real não utilizado. Nenhum commit, push ou publicação.

## Correção de inicialização no Hostinger (3 de dezembro de 2026)

- Achado no código/pacote (não confirmado por logs de produção): o ZIP trazia `.env` com `NODE_ENV=production` e `SESSION_SECRET=REPLACE_ME`; `server.js` lança erro antes de `listen`, o processo encerra e o proxy responde 503. O `.env` ativo foi removido do pacote (modelo mantido em `hostinger.env.example`).
- `server.js`: rejeita placeholders de `SESSION_SECRET` em produção, verifica escrita no diretório do SQLite, trata erro de bind (`EADDRINUSE`/`EACCES`) com log claro, registra `uncaughtException`/`unhandledRejection` e encerra com SIGTERM/SIGINT fechando HTTP e SQLite.
- Pendente de validação com logs reais da Hostinger (Build logs, Runtime logs, Resource Usage); NPROC/memória continuam hipóteses não confirmadas.
