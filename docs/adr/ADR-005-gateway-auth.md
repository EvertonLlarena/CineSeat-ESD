# ADR-005: Autenticação e proteção no gateway

**Status:** aceito · **Data:** 02/12/2026

## Contexto

O CineSeat tem uma única entrada pública e cinco serviços que precisam saber quem é o cliente. Três perguntas precisavam de resposta:

- como os serviços confiam na identidade sem compartilhar um segredo;
- como limitar abuso sem tornar o Redis uma dependência da compra;
- como expor o painel de demonstração, que injeta falhas e reprocessa a DLQ, sem abrir os serviços internos.

## Decisão

1. **Cadastro e login no gateway:** as senhas ficam no banco do gateway com scrypt (N=16384, r=8, p=1, sal aleatório). O login com um e-mail desconhecido também calcula um hash, para que o tempo de resposta não revele quais e-mails existem.
2. **JWT RS256 com chaves geradas a cada início:** o gateway gera o par de chaves ao iniciar e publica a chave pública em `GET /.well-known/jwks.json`.
   - **Conteúdo do token:** `sub`, `email`, `name` e `role` (`customer` ou `admin`), emissor `cineseat-gateway`, audiência `cineseat` e validade de 1 h (`ACCESS_TOKEN_TTL_SECONDS`).
   - **Verificação nos serviços:** cada serviço valida o token sozinho, com a chave pública obtida do JWKS e guardada em cache (`@cineseat/service-kit`, biblioteca `jose`). Só aceita RS256, com o emissor e a audiência certos.
3. **Rate limit no Redis, por usuário ou por IP:** o limite é de `RATE_LIMIT_MAX` requisições por minuto, 300 por padrão.
   - **Chave do contador:** um token válido conta por usuário. Qualquer outro caso, inclusive um token falso, conta por IP, então forjar um token não escapa do limite.
   - **Isentos:** health, métricas, JWKS e arquivos estáticos.
   - **Redis fora do ar:** o limite deixa as requisições passarem (*fail open*).
4. **Administração só pelo gateway:** `/api/admin/payment/*`, `/api/admin/notifications/*`, `/api/admin/reservations/*` e `/api/admin/canary` exigem o papel `admin`. As rotas `/admin/*` dos serviços não têm autenticação própria, e só são alcançáveis porque o gateway as repassa. O administrador de demonstração é criado no primeiro início, com a senha em `ADMIN_PASSWORD`.
5. **Só o gateway é publicado:** no Compose, os serviços, o PostgreSQL, o Redis e o AMQP não têm portas no host. Ficam publicadas só as ferramentas de operação, todas em `127.0.0.1`.

## Alternativas consideradas

| Alternativa | Por que não foi escolhida |
|---|---|
| JWT HS256 com segredo compartilhado | Qualquer serviço que verifica também poderia emitir tokens |
| Chaves persistentes ou num gerenciador de segredos | Evitaria invalidar os tokens a cada reinício, mas exige guardar e rotacionar a chave privada, custo desproporcional para o ambiente local |
| Sessão no servidor com cookie | Cada serviço teria de consultar o gateway, que viraria dependência de toda requisição |
| Rate limit que bloqueia se o Redis cair (*fail closed*) | Uma falha do Redis derrubaria a venda inteira, contrariando o [ADR-001](ADR-001-seat-source-of-truth.md), que tira o Redis do caminho crítico |
| Autenticação própria em cada rota de admin dos serviços | Mais código em cinco lugares, para rotas que já não são alcançáveis de fora |

## Consequências

- **Positivas:** os serviços confiam na identidade sem segredo compartilhado; o Redis pode cair sem parar a compra; a superfície exposta é só o gateway.
- **Negativas:**
  - Reiniciar o gateway invalida todos os tokens, e os clientes precisam entrar de novo. Nos testes longos, isso exige um novo login.
  - Não há revogação antes da expiração.
  - Durante uma queda do Redis, não há limite de requisições.
  - Se a rede interna for comprometida, as rotas `/admin/*` dos serviços ficam sem proteção.

## Validação

Resultados completos em [docs/results.md](../results.md).

- **Teste P3:** com o gateway configurado para 20 requisições por minuto e tokens de 10 s:
  - **401:** sem token; payload alterado para `role: admin`; assinatura alterada; token sem assinatura (`alg: none`); token vencido.
  - **403:** token de usuário numa rota de admin.
  - **429:** um usuário recebeu exatamente 20 respostas 200 e 5 respostas 429, e o limite por IP também barrou a rajada anônima, com `Retry-After`.
  - **Portas:** Catálogo, Reservas, Pagamento, Notificações, PostgreSQL, Redis e AMQP não estão acessíveis do host.
- **Testes de integração do gateway:** cadastro, login, emissão e verificação do token, rotas de admin e rate limit.
