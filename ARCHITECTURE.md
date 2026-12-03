# Arquitetura do CASCADE

## Visão geral

O CASCADE é uma aplicação web monolítica modular, adequada para uma instância
Node.js gerenciada. A interface está em migração gradual para React + Vite: o build
`dist/` é servido pelo Express junto da API REST; `/legacy` preserva a interface anterior.
O navegador mantém a edição em memória e persiste o estado completo do
workspace por `PUT`, enquanto o SQLite armazena contas, sessões, permissões,
estado atual e snapshots.

```text
Browser UI (Vite build; React controls + legacy editor)
        |
        | HTTPS / cookie de sessão / JSON REST
        v
Express 5 (server.js)
  |-- autenticação, autorização e convites
  |-- liveness/readiness: /healthz e /readyz
  |-- versionamento otimista e exportação/histórico
  |-- arquivos estáticos
        |
        v
SQLite + WAL (better-sqlite3)
  |-- users, sessions
  |-- workspaces e workspace_members
  |-- workspace_invites
  |-- workspace_versions
```

## Limites de responsabilidade

### Interface

`src/main.jsx` monta componentes React isolados para orientação do layout e zoom.
O editor/canvas hierárquico e seu modelo de edição continuam em JavaScript imperativo
em `index.html`; `legacy/index.html` guarda o snapshot executável para rollback e é
também fallback quando `dist/` não existe. O objeto `state` permanece o modelo local. A interface possui busca interativa,
indicador persistente de salvamento, recuperação local de conflitos, navegação
por teclado, painéis de equipe e histórico com prévia. Ela nunca é a autoridade
de permissões: o backend valida todas as mutações.

### API

`server.js` valida ambiente, abre o banco, executa migração idempotente,
registra sessões e atende as rotas. Todas as rotas protegidas usam a sessão
HTTP-only e verificam associação ao workspace e papel do usuário. Renomeação,
duplicação e exclusão exigem papel `owner` ou `admin`; a duplicação copia apenas
o estado salvo e cria uma cópia privada, sem membros ou convites do original.

A gravação do estado usa `state_version`. Toda gravação e restauração exige
`expectedVersion` ou equivalente; se a revisão estiver desatualizada, a API
responde `409`. A restauração de um snapshot cria uma nova versão em vez de
apagar o histórico. Administradores globais são provisionados por operador
confiável usando `npm run promote-admin`, nunca por cadastro público ou e-mail
não verificado.

### Persistência

`schema.sql` cria instalações novas. Na inicialização, o servidor detecta
colunas ausentes em bancos antigos e aplica a migração mínima necessária antes
de aceitar tráfego. O SQLite usa WAL, foreign keys e queries parametrizadas.

O caminho relativo de `DATABASE_PATH` é resolvido a partir de `__dirname`.
Em produção, deve-se preferir um volume persistente e gravável. O modelo é de
uma instância: múltiplas réplicas não devem compartilhar um arquivo SQLite.

## Contratos operacionais

- `GET /healthz`: liveness simples para o proxy; retorna `{"status":"ok"}`.
- `GET /readyz`: verifica integridade SQLite; retorna `{"status":"ready","database":"ok"}`.
- `PORT`: padrão `3000` para Hostinger Web/Cloud, respeitando valor injetado.
- `NODE_ENV=production`: exige `SESSION_SECRET` com pelo menos 32 caracteres.
- `npm run dev`: inicia Express e Vite (5173), com proxy de API para `PORT` (4173 no `.env.example`).
- `npm run build`: gera `dist/`; execução de produção deve construir esse artefato antes de `npm start`.
- `npm start`: inicia apenas o Express em `server.js`; sem build, entrega o fallback legado.
- Node.js `22.x`: fixado para compatibilidade previsível com `better-sqlite3`.

## Evolução planejada

O limite operacional atual é um processo Node.js e um arquivo SQLite persistente.
Não escale horizontalmente apontando várias réplicas para o mesmo arquivo: WAL não
é banco distribuído, gravações de sessão concorrem no mesmo SQLite e o rate limit
MFA permanece local ao processo. Tempos sintéticos de renderização do browser não
medem throughput do servidor nem concorrência.

O próximo salto é migrar, com adaptador explícito e importação que preserve os dados,
para PostgreSQL ou MariaDB/MySQL; mover sessões e rate limits para stores distribuídos;
e executar testes de carga, backup/restauração e recuperação. Somente então habilitar
balanceamento e múltiplas réplicas, filas ou WebSockets.

## Operação na Hostinger

Consulte [`HOSTINGER-SETUP.md`](./HOSTINGER-SETUP.md) para os campos do painel,
variáveis, logs e diagnóstico de `503`. Nunca inclua `.env`, bancos, logs ou
`node_modules` no repositório ou no ZIP de implantação.
