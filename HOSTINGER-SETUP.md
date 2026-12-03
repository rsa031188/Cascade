# CASCADE na Hostinger Web/Cloud

Este projeto foi preparado para a aplicação Node.js gerenciada da Hostinger.
O ZIP não inclui `.env` ativo, `node_modules`, banco SQLite nem credenciais reais;
o modelo está em `hostinger.env.example`. Defina as variáveis no painel (ou importe
uma cópia preenchida do modelo) antes de iniciar.

## Configuração do painel

Use os seguintes valores em **Websites → Create site → Web App**:

- **Framework preset:** Express
- **Node.js:** 22.x (22.12 or later; `package.json` enforces `^22.12.0`)
- **Package manager:** npm
- **Root directory:** o diretório que contém diretamente `package.json` e `server.js`
- **Entry file:** `server.js`
- **Install/build dependencies:** mantenha as `devDependencies` durante o build (`npm ci --include=dev`); Vite está em `devDependencies`.
- **Build command:** `npm run build`
- **Start command:** `npm start`
- **Output directory:** vazio
- **Health check:** `GET /healthz`, se o painel oferecer essa opção

Se for enviado um ZIP, não configure a pasta pai como raiz por engano. O
`package.json`, o `server.js`, o `schema.sql`, o `index.html`, `src/` e `legacy/`
precisam estar na raiz efetiva da aplicação. O build gera `dist/`, que deve ser
preservado no release antes de iniciar Express.

## Variáveis de ambiente

O pacote inclui `hostinger.env.example` com valores de exemplo (não há `.env` ativo: um `.env` com `NODE_ENV=production` e `SESSION_SECRET=REPLACE_ME` dentro do release fazia o Express encerrar na inicialização, o que o proxy reporta como 503). Preencha os campos no painel da Hostinger ou importe uma cópia do modelo já com o segredo real; nunca envie esse arquivo preenchido no ZIP/repositório. Em produção o servidor recusa placeholders (`REPLACE_ME`, `change-me`, o exemplo abaixo) e segredos com menos de 32 caracteres:

```env
PORT=3000
SESSION_SECRET=<cole-aqui-o-valor-gerado-pelo-comando-abaixo>
DATABASE_PATH=./data/cascade.sqlite
NODE_ENV=production
```

O servidor lê e valida `process.env.PORT`, escuta em `0.0.0.0` e usa 3000 apenas como fallback. Se o runtime injetar uma porta, ela prevalece sobre a definida no arquivo `.env` (`dotenv` não sobrescreve variáveis já fornecidas). Use a porta definida/injetada pelo painel; não configure uma porta arbitrária nem use a porta local 4173 no Web/Cloud gerenciado.

O `SESSION_SECRET` é obrigatório em produção. Gere um valor novo com:

```bash
node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"
```

`DATABASE_PATH=./data/cascade.sqlite` faz o servidor criar o diretório `data`
a partir do diretório da aplicação. Se o plano fornecer um caminho persistente
e gravável, prefira um caminho absoluto nesse volume. SQLite em filesystem
efêmero perde dados e sessões quando o deploy é substituído.

## Diagnóstico do 503

1. Abra **Deployments → Build logs** e confirme que `better-sqlite3` foi
   instalado sem erro.
2. Confirme que `npm run build` terminou e que o pacote/release manteve `dist/`.
3. Abra **Runtime logs** e procure a linha:

   ```text
   CASCADE is listening on 0.0.0.0:<porta>
   ```

4. Se aparecer `SESSION_SECRET must contain at least 32 characters` ou
   `SESSION_SECRET is still a placeholder value`, corrija a variável no painel e
   faça redeploy (causa mais provável quando o processo nunca chega a escutar).
   Se aparecer `CASCADE could not listen ... EADDRINUSE`, há outro processo
   CASCADE ativo/preso no plano; verifique Resource Usage e redeploy.
5. Se aparecer `SQLITE_CANTOPEN`, `EACCES` ou `permission denied`, corrija
   `DATABASE_PATH` para um diretório gravável.
6. Se aparecer `Cannot find module 'better-sqlite3'` ou erro de bindings,
   confirme Node 22.x, use `npm ci`/instalação automática e não envie
   `node_modules` no ZIP.
7. Se o processo iniciar mas o site retornar 503, confira também **Resource Usage**: limite de processos (NPROC) ou memória pode deixar indisponíveis todas as apps do plano. Verifique Runtime logs, Build logs e `stderr.log`; depois reinicie/redeploy. Confirme ainda raiz do app e start command `npm start`.
8. Depois do redeploy, abra `/healthz`. O retorno esperado é:

   ```json
   {"status":"ok"}
   ```

## Limite arquitetural importante

SQLite WAL é uma estratégia de persistência de instância única, não um banco
compartilhado. Execute um único processo Node.js usando volume persistente e
gravável; não inicie réplicas/workers contra o mesmo arquivo SQLite. As medições
de renderização do navegador não estabelecem capacidade do servidor. O rate limit
de MFA é local ao processo e as sessões ainda persistem no SQLite. Para escala
horizontal ou maior concorrência de escrita, migre com preservação dos dados para
PostgreSQL ou MariaDB/MySQL, distribua sessões e rate limits e valide carga,
backup/restauração e recuperação de falhas antes de adicionar réplicas.

## Fontes oficiais consultadas

- [Deploy Node.js website in Hostinger](https://www.hostinger.com/support/how-to-deploy-a-nodejs-website-in-hostinger/)
- [Select the Node.js version](https://www.hostinger.com/support/how-to-select-the-node-js-version-for-your-application/)
- [Fix failed to build Node.js application](https://www.hostinger.com/support/fix-failed-to-build-application-error-hostinger-node-js/)
- [Add environment variables](https://www.hostinger.com/support/how-to-add-environment-variables-during-node-js-application-deployment/)
- [Troubleshoot with build logs](https://www.hostinger.com/support/how-to-troubleshoot-a-failed-node-js-deployment-using-build-logs/)
- [Use Node.js runtime logs](https://www.hostinger.com/support/how-to-use-node-js-runtime-logs-at-hostinger/)
- [Node.js limits for Web and Cloud plans](https://www.hostinger.com/support/hostinger-node-js-limits-for-web-and-cloud-plans/)
