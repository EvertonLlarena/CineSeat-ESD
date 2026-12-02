# ADR-007: Mapa de assentos ao vivo com Server-Sent Events

**Status:** aceito · **Data:** 02/12/2026

## Contexto

Numa estreia, muitos clientes olham o mesmo mapa ao mesmo tempo. Se o mapa só muda quando a página é recarregada, o cliente escolhe um assento que já foi reservado e recebe 409. O mapa precisa mudar sozinho na tela de quem está olhando, e isso não pode multiplicar as leituras em Reservas, que é o dono do estado ([ADR-001](ADR-001-seat-source-of-truth.md)).

## Decisão

1. **Leitura do mapa com API Composition e Cache-Aside:** o Catálogo junta o layout, que é dele, com os estados dos assentos, que vêm de Reservas, e guarda o resultado no Redis.
   - **Prazo do cache:** `SEATMAP_TTL_SECONDS`, 5 s por padrão.
   - **Reconstrução compartilhada:** todas as leituras simultâneas de uma sessão sem cache esperam uma única reconstrução, o que evita uma avalanche sobre Reservas.
   - **Reservas fora do ar:** sem cache, o mapa responde 503.
   - **Desligamento:** `CACHE_ENABLED=false` desliga o cache, para o experimento E2.
2. **Mudanças pelo RabbitMQ, com Messaging Fanout:** cada instância do Catálogo cria a sua própria fila exclusiva, ligada a `seat.held`, `seat.released` e `reservation.confirmed`. Assim, cada instância recebe todas as mudanças, invalida o cache e avisa os navegadores que ela atende.
3. **Entrega ao navegador por Server-Sent Events:**
   - **Rota:** `GET /api/catalog/sessions/:id/events`, repassada pelo gateway como qualquer outra rota HTTP.
   - **Mensagens:** cada mudança chega como um evento `seats` com os assentos e o novo estado.
   - **Conexão:** uma mensagem de keep-alive a cada 15 s mantém a conexão aberta através de proxies, e `retry: 3000` diz ao navegador para reconectar em 3 s se ela cair.
4. **Polling como reserva:** se o stream falhar, ou se o navegador não tiver `EventSource`, a página consulta o mapa a cada 3 s e mostra "Atualizando a cada 3 s" no lugar de "Ao vivo". Quando o stream volta, a página recarrega o mapa uma vez, para recuperar o que perdeu, e para o polling.

## Alternativas consideradas

| Alternativa | Por que não foi escolhida |
|---|---|
| WebSocket | O fluxo é só do servidor para o navegador; o WebSocket exige tratamento próprio no proxy e no rate limit, e reconexão escrita à mão |
| Só polling | Simples, mas cada navegador geraria uma leitura a cada poucos segundos, e a mudança demoraria até um intervalo para aparecer |
| Uma fila compartilhada entre as instâncias do Catálogo | Cada evento chegaria a uma única instância, e os navegadores ligados às outras não seriam avisados |
| Invalidar o cache só pelo TTL | Mais simples, mas o mapa ficaria desatualizado por até 5 s depois de cada reserva |

## Consequências

- **Positivas:**
  - A mudança aparece em outro navegador em cerca de 100 ms.
  - O SSE passa pelo proxy HTTP comum e reconecta sozinho.
  - O cache absorve quase todas as leituras.
  - O TTL limita o atraso se um evento se perder.
- **Negativas:**
  - Cada navegador mantém uma conexão aberta com uma instância do Catálogo.
  - Cada instância precisa da sua fila.
  - O mapa continua com consistência eventual: entre a reserva e o evento, outro cliente ainda pode ver o assento livre e receber 409.

## Validação

Resultados completos em [docs/results.md](../results.md).

- **Navegador, com Playwright:** a mudança de um assento chegou a um segundo navegador em 104 ms.
- **Critério 2 e E2:** com 200 VUs por 5 min e 1 compra por segundo, o p95 do mapa foi de 7,6 ms com cache e 12,7 ms sem.
  - **Acerto do cache:** 98,9%.
  - **Leituras em Reservas:** caíram de 48.936 para 448.
- **Testes de integração:** o evento invalida o cache e chega ao navegador pelo SSE; uma única reconstrução atende leituras simultâneas; o mapa responde 503 sem cache e com Reservas fora do ar.
- **Métrica:** `sse_clients`, no painel do Grafana, mostra quantos navegadores estão ligados.
