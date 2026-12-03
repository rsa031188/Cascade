# CASCADE — planejamento de multi-tenancy e Superadmin

**Status:** base inicial multi-tenant e telas separadas implementadas localmente na branch `feat/tree-navigation-plan-limits`; não significa commit ou publicação. Planos pagos, processamento financeiro e cobertura enterprise completa continuam pendentes.

## 1. Situação atual verificada

O produto mantém `users`, `workspaces`, `workspace_members`, `workspace_invites`, `workspace_versions` e `sessions`; agora acrescenta aditivamente `organizations`, `organization_members`, convites por organização, departamentos, equipes, catálogos de limites/planos, assinaturas manuais, pedidos de upgrade, auditoria e `admin_sessions`. `workspaces.organization_id` é nullable: `NULL` conserva o workspace pessoal legado. Projetos e níveis da árvore continuam em `state_json`.

O backend oferece autorização inicial por tenant e workspace; papéis institucionais são `owner`, `admin`, `editor`, `reader`. A UI `/organization` cobre operações institucionais básicas e `/superadmin` é uma superfície separada da área cliente, com cookie, sessão e store próprios. Ainda é a mesma aplicação Node/origem; deployment em host/serviço isolado não foi feito. A matriz de autorização e os fluxos ainda exigem revisão de cada endpoint e expansão de testes antes de uso comercial amplo; a interface institucional não cobre todas as ações administrativas.

Os limites Free implementados nesta etapa são configuráveis na tabela `plan_limits` e aplicados no servidor a workspaces por proprietário/organização, crescimento de projetos e colaboradores. Limites de projeto e colaboração consultam o plano efetivo da organização; duplicação, salvamento e restore não podem exceder o teto. Convites de organização contam membros não-owner e convites pendentes no tenant, pois a associação institucional dá acesso aos workspaces organizacionais. Compartilhamento pessoal segue por workspace; os projetos continuam em JSON. O pedido inicial descreve colaboradores por projeto; a semântica implementada é agregada, e deve ser confirmada antes de eventual normalização por projeto.

## 2. Princípios obrigatórios

1. **Não atribuir tenant por inferência.** Usuários, workspaces e convites atuais permanecem pessoais/legados até uma decisão explícita e uma migração auditável.
2. **Autorização no backend.** Toda consulta, escrita, convite, exportação, snapshot e ação administrativa que passe a aceitar `organizationId` deve validar associação do usuário e papel naquela organização e no recurso-alvo. A UI não é uma barreira de segurança.
3. **Escopo de tenant em cada relação.** Consultas por IDs devem filtrar simultaneamente o ID do recurso e sua organização/workspace autorizado. FKs e índices compostos devem reforçar a integridade quando suportados.
4. **Migração aditiva e reversível.** Criar tabelas/colunas novas, mapear gradualmente dados existentes e manter IDs e relações atuais. Fazer backup e dry-run antes de qualquer backfill; nenhuma remoção automática.
5. **Separação entre portal e administração da plataforma.** O Superadmin não será uma aba ou modo dentro da interface normal do cliente.
6. **Sem decisões comerciais inventadas.** Planos, preços, ciclo de cobrança, tolerâncias, trials e política de suspensão dependem de aprovação. Nenhuma tela deve simular cobrança ou prometer upgrade ainda não disponível.

## 3. Modelo institucional implementado inicialmente e limites do modelo

Entidades candidatas e responsabilidades:

- `organizations`: identidade e estado institucional; slug/domínio, datas e estado operacional.
- `organization_members`: relação `organization_id` + `user_id`, papel institucional e estado do vínculo; restrição única por organização/usuário.
- `organization_invites`: convite vinculado a organização e, quando aplicável, a workspace; token armazenado com hash, expiração, uso/revogação e papel concedido.
- `workspaces.organization_id` opcional inicialmente: `NULL` conserva workspace pessoal; associação ocorre apenas por fluxo aprovado por owner e com registro de auditoria.
- Relações futuras de `departments`, `teams` e associações explícitas de membros; evitar armazenar uma organização como campo de texto ou usar papel global para conceder acesso local.
- `audit_logs`: ator, tenant/escopo, ação, alvo, instante, resultado e metadados minimizados; não gravar conteúdo completo das caixas por padrão.

A árvore continua sendo o modelo de domínio e a preferência de layout continua individual por usuário. Mudanças de orientação não devem atravessar tenant nem modificar estado compartilhado.

### Autorização sugerida

- Papel institucional controla administração de membros, unidades e workspaces dentro da organização.
- Papel de workspace continua controlando leitura/edição do workspace; papel institucional não substitui automaticamente essa autorização, salvo regra explícita e testada para administradores institucionais.
- Convites institucionais só podem ser aceitos pela conta autenticada prevista ou por um processo seguro de associação. IDs fornecidos pelo cliente nunca definem o tenant autorizado.
- Exportação, snapshots, restore, busca, duplicação, importação e operações de lote precisam da mesma verificação de escopo usada para abrir o workspace.
- O admin global da plataforma não deve ser usado como atalho permanente para permissões de cliente; acessos de suporte devem ser separados, justificados, temporários e auditados.

## 4. Sequência recomendada

### Fase A — fechar a base de segurança atual

- Manter testes IDOR entre workspaces de usuários distintos em todas as famílias de rotas.
- Enumerar endpoints e classificar leitura, escrita, gestão, exportação e ações de alto impacto.
- Acrescentar testes de migração com dados legados, concorrência de versões e permissões viewer/member/admin.
- Decidir retenção e limites de histórico; os sete dias do prompt ainda não têm expiração automática implementada.

### Fase B — especificar e aprovar domínio institucional

- Aprovar diferença entre workspace pessoal e workspace organizacional, política de propriedade, convite, saída/exclusão, transferência de owner e tratamento de contas já existentes.
- Definir papéis e matriz de permissões com exemplos concretos.
- Definir se usuários podem pertencer a múltiplas organizações, se departamentos/equipes podem aninhar e onde os projetos residem.
- Definir auditoria, retenção, exportação e exclusão de tenant.

### Fase C — implementar multi-tenancy aditiva

- Criar tabelas e FKs novas sem tornar `organization_id` obrigatório para workspace pessoal.
- Implementar camada de autorização centralizada para organização e workspace; evitar espalhar condições ad hoc nas rotas.
- Migrar primeiro dados de teste e, depois, um tenant piloto com backup e relatório de diferenças.
- Cobrir tentativas com IDs de outro tenant, associação indevida, convite expirado/revogado, troca de papéis, exportação e concorrência.
- Só então liberar departamentos, equipes, políticas institucionais e relatórios.

### Fase D — Superadmin separado

Criar aplicação/host independente, por exemplo `admin.cascade` sob domínio controlado, com autenticação e sessão distintas, MFA obrigatório antes de operações sensíveis e autorização global explicitamente concedida fora do cadastro público. Não reutilizar a interface de workspace do cliente nem expor rotas administrativas por simples ocultação de botões.

Módulos possíveis, em entregas graduais:

1. Visão operacional de saúde, filas e uso agregado com privacidade/minimização.
2. Busca e gestão de contas e organizações, com acesso ao conteúdo do cliente desativado por padrão.
3. Configuração/versionamento de limites e planos, incluindo período de vigência, validação e registro de alterações.
4. Assinaturas/pagamentos/trials/cupons somente após aprovação do modelo comercial e integração de provedor.
5. Auditoria e relatórios financeiros somente quando houver fontes e regras aprovadas.

Ações globais devem exigir confirmação reforçada para bloqueio, exclusão, alteração de plano ou acesso excepcional a conteúdo. Registrar antes/depois sem segredos; possibilitar reversão onde tecnicamente segura. Não criar `impersonate` silencioso: qualquer suporte assistido deve ser temporário, consentido quando aplicável e inteiramente auditável.

## 5. Testes de aceite antes de ativar tenants

- Dois usuários de organizações distintas não conseguem ler, alterar, exportar, pesquisar, restaurar ou convidar para recursos alheios, mesmo alterando IDs e tokens.
- Membro não associado à organização não obtém acesso por conhecer um `workspaceId`; usuário associado mas sem papel de workspace também segue a política aprovada.
- Operações dentro da mesma organização e workspaces pessoais continuam funcionando; os dados preexistentes preservam ID, versão e state.
- Migração interrompida pode ser retomada sem duplicar membros ou perder conteúdo.
- Revogação/remoção passa a valer imediatamente nas rotas de sessão já abertas.
- A interface administrativa não compartilha cookies/sessão nem permissões com a área do cliente.
- Configuração de plano não apaga dados nem impede leitura após redução de limite; alterações comerciais têm vigência e auditoria.

## 6. Limites atuais e decisões ainda necessárias

- A cobrança real não existe. O catálogo não define preço; pedidos de upgrade são resolvidos manualmente e a API declara explicitamente que nenhum pagamento foi iniciado.
- A tela `/superadmin` tem login/MFA TOTP, resumo, planos/limites, organizações, solicitações e auditoria básicos. O desafio TOTP bloqueia após cinco falhas durante janela de 15 minutos, por IP+conta; esse contador é local ao processo e precisa de armazenamento compartilhado em deployment horizontal. Faltam billing, trials, cupons, receita, pagamentos, métricas comerciais, recuperação de MFA e interface completa de gestão de usuários.
- O portal `/organization` é inicial: mostra membros e permite criar organização/workspace, convite, departamento/equipe e pedido de upgrade. Gestão completa de papéis, remoção e transferência de owner, associação de membros a equipes e relatórios ainda não estão cobertos na UI.
- Testes atuais comprovam migração aditiva, isolamento entre tenants em rotas representativas, listagem/leitura/escrita por editor, reader sem escrita, cotas Free/Enterprise de workspace/projetos/convites e restore, limite de convite sob suspensão, MFA inicial/throttling e upgrade manual sem pagamento. Não equivalem a auditoria de todas as famílias de API nem cobrem concorrência de convites/restore ou isolamento de exportação/busca em uma matriz exaustiva.
- Não implemente MFA para cliente, política de retenção, cobrança, PostgreSQL, backup/restore operacional, GDPR/DSAR, exportação/exclusão institucional, trilhas avançadas ou relatórios antes de requisitos e regras aprovadas.
- O limite de colaboradores continua agregado, não por projeto; histórico ainda não expira automaticamente após sete dias. A UI atual de equipe e a relação entre convites de workspace e de organização requerem revisão antes de lançamento multi-tenant amplo.

### Evidência desta rodada

`npm test` passou com 3/3 testes após as alterações de segurança. O benchmark Playwright `tests/tree-performance-qa.py` usa dados sintéticos em SQLite temporário, aguarda nós e primeiro SVG, e validou 325/1.000/5.000 nós em 652,1/1.526,8/8.021,6 ms, respectivamente; cada caso produziu um path SVG com vários segmentos. Em 325 nós o drag levou 1.054,8 ms e alterou a posição/hierarquia; a falha encontrada era payload substituído pelos handlers ancestrais e foi corrigida com `stopPropagation()` no início do drag. Heap reportado aproximado: 4,4/8,5/13,9 MB em uma passagem por tamanho. Viewports 768×1024, 820×900 e 821×900 mantiveram largura de documento igual à viewport, canvas/ferramentas dentro da tela e controle de layout visível. São medições sintéticas de uma execução em Chromium, não garantia de desempenho em dispositivos reais. Consulte `DEVELOPMENT_STATUS.md` para o fechamento e limitações finais.
