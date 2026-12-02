# Stack tecnológica

| Camada | Escolha | Justificativa | Trade-off aceito |
|---|---|---|---|
| Linguagem | TypeScript, Node.js 22 | Uma linguagem só reduz o custo de revisão entre as frentes, e os tipos protegem contratos | CPU intensiva não é o ponto forte; aqui a carga é principalmente de E/S |
| Framework HTTP | Fastify 5, com `@fastify/http-proxy`, `@fastify/rate-limit` e `@fastify/static` | Leve, rápido e com plugins de proxy, rate limit e arquivos estáticos | Menos estrutura pronta que o NestJS; organização fica a cargo da equipe |
| Repositório | Monorepo com npm workspaces | Um único CI; o `service-kit` compartilha health, métricas, banco, AMQP, autenticação e tracing; `contracts` compartilha schemas e seed | Risco de acoplamento; o `service-kit` fica restrito a infraestrutura, sem regra de negócio |
| Contratos | Zod | Valida as requisições e os eventos com os mesmos schemas, em tempo de execução | Os tipos e os schemas precisam andar juntos |
| Banco | PostgreSQL 17, um banco lógico por serviço | Atomicidade e `SKIP LOCKED` sustentam reserva, SAGA e Outbox | Em uma única instância (poupa recursos), é ponto único de falha do ambiente; o isolamento é lógico |
| Acesso a dados | SQL explícito com `pg` e migrações em SQL | A atualização condicional é central e precisa ser visível; uma dependência a menos que o Kysely previsto no Projeto 02 | Mais código repetido que um ORM ou um query builder |
| Cache e limites | Redis 8, com `ioredis` | Cache-Aside e contadores compartilhados entre réplicas | Dado perdido é tolerável: o sistema fica mais lento, mas não incorreto |
| Mensageria | RabbitMQ 4 | Retry com TTL e DLQ nativos, adequados a eventos de domínio | Não reprocessa histórico como o Kafka, o que não é requisito |
| Circuit Breaker | `opossum` | Biblioteca madura para Node.js | Estado por réplica, não compartilhado |
| Autenticação | JWT RS256 com `jose`; senhas com scrypt | Serviços validam com a chave pública, sem poder emitir tokens | Revogação difícil; mitigada com expiração de 1 h |
| E-mail | `nodemailer` e Mailpit | O Mailpit simula o provedor e mostra os e-mails na demonstração | Não testa entrega real |
| Frontend | React 19 e Vite, servido pelo gateway | Mesma origem da API, sem CORS; SSE com polling como reserva | Um build a mais na imagem |
| Containers | Docker Compose | Exigido pela especificação; `--scale` e perfis permitem réplicas e canary | Não demonstra orquestração como o Kubernetes, cujo custo não se justifica aqui |
| CI | GitHub Actions, Semgrep, Trivy | Integração direta com o repositório; SAST, SCA, segredos e configuração | Falsos positivos podem exigir triagem |
| Supply chain | GHCR, Trivy (SBOM CycloneDX) e Cosign keyless | Imagens com origem verificável e lista de componentes assinada | Depende do Sigstore e do OIDC do GitHub |
| Carga | k6 (contêiner na rede do Compose) | Cenários em código e limiares de aprovação | k6 e sistema na mesma máquina competem por recursos; o hardware é registrado |
| Observabilidade | Prometheus, Grafana, OpenTelemetry e Jaeger | Métricas sustentam os critérios, e o tracing mostra a SAGA ponta a ponta | Mais contêineres no ambiente local; custo do tracing não medido |
| Testes | Vitest, Testing Library | Rápido e com suporte direto a TypeScript e React | Nenhum relevante para o projeto |
