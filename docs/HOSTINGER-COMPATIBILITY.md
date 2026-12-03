# CASCADE na Hostinger — compatibilidade e segurança

Atualizado em 3 de dezembro de 2026. Avaliação da cópia local do CASCADE e da documentação oficial da Hostinger. Não houve acesso à conta/servidor de produção nem ao banco real; portanto, a causa exata do 503 depende dos logs e indicadores do plano.

## Conclusão

O código atual é compatível com o fluxo gerenciado de Node.js da Hostinger usando o preset **Express**, com Node.js **22.12+ da linha 22.x**, npm e uma única instância Express. O servidor honra `process.env.PORT`, valida o valor e faz bind em `0.0.0.0`; em smoke local com `NODE_ENV=production`, porta aleatória injetada pelo ambiente e banco SQLite temporário, `/`, `/healthz` e `/readyz` responderam HTTP 200. Isso valida o arranque e o contrato local, mas não substitui um teste dentro do plano Hostinger.

A resposta genérica “503 Service Unavailable” não identifica por si só um defeito do CASCADE nem uma invasão. A própria Hostinger documenta que, em Node.js, 503 frequentemente decorre de limite de processos (NPROC) ou memória. Também há causas de arranque que deixam o proxy sem aplicação, como `SESSION_SECRET` inválido, porta incorreta, falha de instalação do módulo nativo ou caminho SQLite sem permissão. Sem Runtime logs/Build logs/Resource Usage do domínio, não é possível afirmar qual delas ocorreu.[1] [2] [3]

## Matriz de compatibilidade

| Área | Requisito verificado | Estado e ação de implantação |
| --- | --- | --- |
| Tipo de aplicação | Backend Express com interface React/Vite incorporada | Selecionar o preset Express, não Vite/React estático: o CASCADE precisa do processo Node para API, sessão e SQLite. Hostinger lista Express entre os presets de backend.[4] |
| Versão Node.js | `package.json` agora exige `^22.12.0`; Vite 8.4.1 e `@vitejs/plugin-react` 6.3.1 exigem `^20.19.0 || >=22.12.0`; melhor-sqlite3 12.11.1 aceita Node 22.x | Selecionar Node 22.x atualizado. Hostinger oferece 18.x, 20.x, 22.x e 24.x; este projeto escolhe especificamente 22.12+ para satisfazer o build e manter ABI testada do binding nativo. Não selecionar 18/20 ou 22 antigo; 24 não é a linha declarada pelo projeto.[5] |
| Package manager | npm; `package-lock.json` presente | Usar npm e `npm ci`/instalação no próprio Hostinger; não enviar `node_modules` de outra máquina. `better-sqlite3` inclui binding nativo, então a instalação deve ocorrer no runtime/plataforma do destino. |
| Build | `npm run build` usa Vite, React e plugin React que estão em `devDependencies` | As dependências de desenvolvimento precisam estar disponíveis durante o build. Se o ambiente executar `npm ci --omit=dev` antes do build, Vite não estará instalado. A configuração Vite não carrega automaticamente o `.env` do servidor para o bundle e lê apenas `PORT` para o proxy local. Conferir Build logs para `vite: not found`, erro de instalação ou binding nativo. |
| Artefato | Vite gera `dist/`; Express serve `dist/index.html` e `/assets` | Configurar o build command `npm run build`, entry/start `server.js`/`npm start` e output directory vazio para esta aplicação Express. Preservar `dist/` no release. Sem `dist/`, há fallback para `legacy/index.html`, mas ele não é o frontend React atual. |
| Porta e interface de rede | `server.js` usa `process.env.PORT || 3000`, rejeita valor não numérico/fora de 1–65535 e chama `app.listen(port, '0.0.0.0')` | Compatível com a porta injetada, desde que o painel/runtime forneça a porta esperada. O dotenv padrão não substitui variáveis que já vieram no processo. Não configurar uma porta privada arbitrária; confirmar o valor em runtime e respeitar o contrato do painel. O smoke local confirmou resposta na porta injetada 53253. Hostinger informa que o plano gerenciado não aceita serviços escutando em portas próprias/customizadas.[2] |
| Start command | `npm start` executa `node server.js`; `Procfile` contém `web: npm start` | Compatível com aplicação web gerenciada. Não iniciar `npm run dev`, Vite isoladamente, `node --watch`, PM2, cluster ou processo duplicado em produção. Hostinger já gerencia o processo Node.[1] [4] |
| Health checks | `/healthz` testa uma consulta SQLite simples; `/readyz` executa `PRAGMA integrity_check` | Configurar `/healthz` como liveness. Usar `/readyz` para diagnóstico/readiness se o painel suportar; a checagem de integridade completa pode custar mais em um banco grande e não deve ser executada em intervalo muito curto. Ambos passaram no smoke local. |
| Persistência | SQLite + WAL; diretório criado pelo app se houver permissão | O valor relativo `./data/cascade.sqlite` depende de escrita e durabilidade do diretório da aplicação. Hostinger cria releases versionados; verificar o caminho absoluto persistente que seu plano oferece e apontar `DATABASE_PATH` para ele antes de produção. Não presumir que o diretório do release é persistente entre deploys. Fazer backup antes de migração. |
| Modelo de processo | Uma instância Node e SQLite local; sem cluster/PM2, WebSocket de entrada ou worker contínuo | Compatível com a arquitetura atual. O app não cria processos-filhos. Hostinger aplica limites compartilhados por plano e indica NPROC; domínios raiz e `www` podem contar como processos separados. Não escalar várias instâncias sobre o mesmo arquivo SQLite.[1] [2] |
| Prazo de requisição | Operações de API são síncronas com SQLite | Hostinger documenta timeout de 120 s por requisição. A arquitetura atual não usa tarefas longas na requisição; importações muito grandes e operações futuras devem ser testadas sob o limite.[2] |
| Arquivo de ambiente | O pacote contém somente `hostinger.env.example` (o `.env` ativo com placeholders foi removido, pois com `NODE_ENV=production` derrubava o processo na inicialização) | `SESSION_SECRET=REPLACE_ME` é intencionalmente curto: em produção o processo recusa iniciar até que seja substituído por um segredo aleatório exclusivo. Não publique valor real no ZIP/repositório; insira-o no painel Hostinger. Hostinger permite importar `.env` durante deployment, mas valores precisam ser revistos e preenchidos pelo operador.[6] |

## Diagnóstico direcionado do 503

O código local foi iniciado com Node 22.23.4/npm 10.9.9 e configuração de produção: porta aleatória injetada pelo processo, `SESSION_SECRET` temporário válido e banco temporário novo. O servidor atendeu `/`, `/healthz` e `/readyz` com HTTP 200. Portanto, não reproduzi um 503 causado pelo contrato de startup do código com configuração válida.

Na Hostinger, verificar nesta ordem:

1. **Runtime logs** e `stderr.log`: procurar `SESSION_SECRET must contain at least 32 characters`, `PORT must be an integer`, `Could not open SQLite database`, `SQLITE_CANTOPEN`, `EACCES`, `Cannot find module 'better-sqlite3'`, erro de bindings, `EADDRINUSE` ou stack trace. A ausência de `CASCADE is listening on 0.0.0.0:<porta>` indica que o processo pode ter falhado antes de abrir o listener.
2. **Build logs** do último deployment: confirmar instalação bem-sucedida de `better-sqlite3`, execução de `npm run build` e existência de `dist/index.html` e `dist/assets/` no release.[7]
3. **Resource Usage**: conferir alertas de NPROC e memória. Se o limite do plano foi atingido, isso pode causar 503 para as apps do plano; verifique se `www` e domínio principal estão executando apps Node duplicadas e se restaram processos de deploy. A orientação Hostinger para liberar todos os processos afeta outros sites do mesmo plano, então só faça isso após confirmar o limite e considerar o impacto.[1] [2]
4. **Configuração do site**: preset Express, root que contém diretamente `package.json`/`server.js`, Node 22.x atualizado, `npm start`, build `npm run build`, variáveis definidas no painel e porta fornecida pelo runtime.
5. **Probes**: consultar `https://SEU-DOMINIO/healthz` e `/readyz`. Se localmente e no runtime existe processo mas só `/readyz` falha, investigar integridade/permissões/concorrência SQLite. Se ambos retornam 503 da camada Hostinger, consultar Resource Usage e logs do processo.

Para fechar o diagnóstico, preciso apenas do trecho relevante dos **Build logs**, **Runtime logs** e valores/status de **Resource Usage** no minuto do erro. Remova e não envie valores de `SESSION_SECRET`, cookies, senhas, tokens, dados de usuários ou o conteúdo do banco.

## Revisão de segurança

### Controles observados

- Produção falha de forma fechada se `SESSION_SECRET` estiver ausente ou tiver menos de 32 caracteres. O template distribuído usa placeholder curto, não uma chave comum válida.
- Senhas são armazenadas com bcrypt work factor 12; sessões usam cookies `HttpOnly`, `SameSite`, `Secure` em produção e armazenamento SQLite. A sessão Superadmin usa cookie/store separados, `SameSite=Strict`, prazo próprio e MFA para operações globais.
- A autorização e o isolamento multi-tenant são verificados no backend; consultas SQLite relevantes usam parâmetros. O servidor não expõe uma pasta pública inteira: serve build/assets e arquivos públicos explicitamente.
- O cabeçalho `X-Powered-By` foi desativado nesta atualização. Há cabeçalhos `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy` e `Cache-Control`.

### Pendências identificadas

- As rotas normais de cadastro/login não têm rate limit próprio no código. Isso deixa risco de abuso de cadastro e tentativa de senha, com consumo de CPU do bcrypt e espaço/SQLite. Superadmin tem limitação em memória, mas ela reinicia junto com o processo e não substitui controles distribuídos. Recomenda-se ativar limitação no edge/WAF ou adicionar throttling apropriado para `/api/auth/login` e `/api/auth/register`, monitorando falsos positivos em IPs compartilhados.
- Não há política CSP explícita nem token CSRF. Cookies `SameSite` e mutações JSON reduzem parte do risco CSRF, mas uma revisão futura deve definir uma CSP compatível com o HTML legado e os estilos/scripts inline antes de ativá-la. HTTPS/HSTS deve ser garantido no domínio/proxy Hostinger; não acrescentar HSTS para subdomínios sem confirmar que todos usam HTTPS.
- SQLite WAL e o throttle local não são mecanismos distribuídos. Não habilitar réplicas apontando para o mesmo SQLite; a arquitetura de produção declarada permanece uma instância.

Essas pendências de segurança não demonstram que o 503 seja causado por ataque. Elas devem ser tratadas separadamente da evidência de recursos/logs.

## References

[1]: https://www.hostinger.com/support/how-to-fix-503-and-too-many-processes-errors-on-node-js-websites-at-hostinger/ "How to fix 503 and too many processes errors on Node.js websites at Hostinger"
[2]: https://www.hostinger.com/support/hostinger-node-js-limits-for-web-and-cloud-plans/ "Hostinger Node.js limits for web and cloud plans"
[3]: https://www.hostinger.com/support/how-to-use-node-js-runtime-logs-at-hostinger/ "How to use Node.js Runtime logs at Hostinger"
[4]: https://www.hostinger.com/support/how-to-deploy-a-nodejs-website-in-hostinger/ "How to add a Node.js web app in Hostinger"
[5]: https://www.hostinger.com/support/how-to-select-the-node-js-version-for-your-application/ "How to select the Node.js version for your application"
[6]: https://www.hostinger.com/support/how-to-add-environment-variables-during-node-js-application-deployment/ "How to add environment variables during Node.js application deployment"
[7]: https://www.hostinger.com/support/how-to-troubleshoot-a-failed-node-js-deployment-using-build-logs/ "How to troubleshoot Node.js deployment build errors at Hostinger"
