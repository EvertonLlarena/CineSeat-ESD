# ADR-003: Pagamento síncrono com Circuit Breaker e eventos assíncronos

**Status:** aceito · **Data:** 05/11/2026 · **Atualizado em:** 02/12/2026, com os valores calibrados e os resultados do Projeto 03

## Contexto

A proposta inclui Circuit Breaker, que pressupõe chamada síncrona, e RabbitMQ, que pressupõe comunicação assíncrona. É preciso definir o que passa por cada caminho.

## Decisão

- **Síncrono (HTTP):** Reservas chama Pagamento com timeout e Circuit Breaker (`opossum`). O cliente está aguardando a resposta.
- **Assíncrono (RabbitMQ via Outbox):** fatos já ocorridos, como `seat.held`, `seat.released`, `reservation.confirmed` e `reservation.cancelled`, vão para Notificações e para a invalidação do cache do Catálogo.

**Valores calibrados** (variáveis `PAYMENT_TIMEOUT_MS` e `BREAKER_*`):

| Parâmetro | Valor | Efeito medido |
|---|---|---|
| Timeout da chamada | 2 s | Um pagamento lento ou parado custa 2 s ao cliente até o circuito abrir |
| Abertura | 50% de falhas numa janela de 10 s, com no mínimo 10 chamadas | Abriu depois de 10 falhas, tanto com Pagamento parado quanto lento |
| Meio-aberto | Depois de 15 s | Uma chamada de teste bem-sucedida fechou o circuito nos dois casos |

**Só o pedido de cobrança passa pelo breaker.** A consulta e a anulação, usadas pela recuperação, chamam Pagamento diretamente, com o mesmo timeout, e são repetidas pela varredura se falharem.

**Com o circuito aberto:** nenhuma cobrança é tentada e a API responde **503 com `Retry-After`**. A reserva continua em `HELD`, e o cliente pode tentar de novo até o fim do prazo. Sem cobrança, não há o que compensar.

**Estado por réplica:** cada réplica de Reservas tem o seu próprio breaker. Com várias réplicas, uma pode abrir antes das outras.

## Alternativas consideradas

| Alternativa | Por que não foi escolhida |
|---|---|
| Tudo assíncrono, com comando de pagamento em fila | Elimina o papel do Circuit Breaker e obriga o cliente a acompanhar o resultado por polling |
| Tudo síncrono, inclusive notificações | Uma falha de e-mail afetaria a compra, aumentando acoplamento e latência |
| Breaker compartilhado entre réplicas (estado no Redis) | Abre para todas ao mesmo tempo, mas acrescenta uma dependência e uma chamada a cada cobrança |

## Consequências

- **Positivas:** o cliente recebe a resposta na hora, e as falhas de Notificações ou do broker não atrapalham a compra.
- **Negativas:** a disponibilidade da compra depende de Pagamento, e o sistema convive com dois modelos de comunicação. A queda rápida (*fail fast*) limita o impacto quando há tráfego suficiente, mas não com tráfego baixo, como mostram as ressalvas abaixo.

## Ressalvas medidas

1. **Com tráfego baixo, o circuito não abre.**
   - **Por quê:** cada chamada que falha espera os 2 s do timeout, então um usuário sozinho faz no máximo 5 chamadas na janela de 10 s, abaixo do mínimo de 10.
   - **O que o cliente vê:** cada pagamento leva 2 s e recebe 202, e a varredura resolve a cobrança depois. O sistema continua correto, mas o cliente não recebe a resposta rápida.
   - **Por que mantivemos os valores:** baixar o mínimo de chamadas faria poucas falhas isoladas abrirem o circuito para todos. Numa estreia, que é o caso de uso, o tráfego é alto, e o circuito abre como esperado.
2. **No meio-aberto, só uma chamada de teste passa por vez.** Se Pagamento estiver lento, os pedidos simultâneos que chegam à réplica durante o teste recebem 503, mesmo sem uma falha nova. Isso apareceu no critério 3, quando uma réplica herdou o circuito meio-aberto de uma rodada anterior. Essas reservas voltaram a `HELD` e foram liberadas no prazo, sem nenhuma inconsistência.

## Validação

Resultados completos em [docs/results.md](../results.md).

- **Critério 5:** com Pagamento parado e depois lento (3 s, acima do timeout), uma rajada de 10 pagamentos simultâneos abriu o circuito.
  - **Com o circuito aberto:** 20 de 20 pagamentos receberam 503, com p95 de 5,8 ms e máximo de 9 ms, contra o limite de 1 s.
  - **Mapa de assentos:** o p95 ficou em 6,7 ms, contra 5,9 ms na linha de base.
  - **Recuperação:** o circuito fechou sozinho pelo meio-aberto.
  - **Depois do teste:** a invariante da SAGA passou.
- **Critério 3:** na rodada de timeouts, 174 pagamentos receberam 503 com o circuito aberto, e todas essas reservas foram liberadas no prazo.
