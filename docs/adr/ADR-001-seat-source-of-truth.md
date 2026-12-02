# ADR-001: PostgreSQL como fonte da verdade do assento

**Status:** aceito · **Data:** 05/11/2026 · **Atualizado em:** 02/12/2026, com os resultados do Projeto 03

## Contexto

A garantia central do CineSeat é vender cada assento uma única vez, mesmo com disputa concorrente e várias réplicas do serviço de Reservas. A proposta do Projeto 01 previa um bloqueio temporário com TTL no Redis. Também não definia qual serviço é dono do estado do assento: o mapa estava no Catálogo, mas a reserva está em Reservas.

Um bloqueio no Redis não sustenta sozinho essa garantia. Em um failover, a replicação assíncrona pode perder o bloqueio, e dois clientes podem acreditar que venceram.

## Decisão

1. O serviço de **Reservas é dono do estado de cada assento**. O Catálogo fica com filmes, sessões e layout, e compõe o mapa consultando Reservas.
2. A disputa é decidida por uma **atualização condicional atômica** no PostgreSQL, dentro da transação que cria a reserva:

```sql
UPDATE session_seats
SET status = 'HELD', reservation_id = $1, hold_expires_at = $2, updated_at = now()
WHERE session_id = $3 AND seat_id = $4
  AND (status = 'AVAILABLE' OR (status = 'HELD' AND hold_expires_at < now()));
```

Uma linha afetada significa que o assento é da reserva. Nenhuma linha afetada desfaz a transação e gera uma resposta 409 com o assento disputado.

3. **Até 4 assentos por reserva, tudo ou nada.** Os assentos são travados sempre na mesma ordem (fila, depois número), o que evita deadlock entre pedidos com os mesmos assentos em ordens diferentes.
4. O **prazo do assento (`$2`) é exatamente o prazo da reserva**, calculado no banco e truncado em milissegundos no `INSERT` da reserva. Veja "Defeito encontrado" abaixo.
5. O **Redis fica fora do caminho crítico**: guarda apenas o cache do mapa e os contadores de rate limit.

## Alternativas consideradas

Desde o Projeto 03, as duas primeiras alternativas existem no código e podem ser ativadas por `SEAT_LOCK_STRATEGY` (`conditional`, `for_update` ou `redis`), o que permitiu medi-las (experimento E1).

| Alternativa | Resultado no E1 | Por que não foi escolhida |
|---|---|---|
| `SELECT ... FOR UPDATE`, checagem na aplicação e `UPDATE` | Correta; vazão igual à da atualização condicional, dentro da variação entre execuções | Mantém o lock da linha por um round-trip a mais, sem ganho medido |
| Lock por assento no Redis (`SET NX PX`), com `UPDATE` sem condição | Correta; a maior vazão nas três execuções, cerca de 20% acima | Coloca o Redis no caminho da venda: se ele cair, as reservas param, e um lock que vence antes do fim da transação deixa de proteger o assento |
| Coluna de versão (bloqueio otimista) | Não medida | Exige ler antes de escrever, sem ganho para este caso |

## Consequências

- **Positivas:** a garantia não depende do Redis; uma reserva vencida pode ser retomada sem esperar a varredura; o mecanismo é simples de testar.
- **Negativas:** toda disputa passa pelo banco de Reservas, que vira gargalo e ponto único de falha da escrita. Aceitamos isso: sem esse banco, o sistema deixa de vender, mas não vende errado.
- **Duplicação controlada:** Catálogo e Reservas recebem os mesmos assentos do seed compartilhado (`packages/contracts`).

## Validação

Resultados completos em [docs/results.md](../results.md).

- **Critério 1:** 1.000 tentativas simultâneas no mesmo assento, com 3 réplicas: 1 sucesso, 999 respostas 409 e nenhum erro. O banco confirma uma única reserva. O cenário rodou duas vezes, com o mesmo resultado.
- **Experimento E1:** as três estratégias, com 3 réplicas e a mesma carga.

| Estratégia | Disputa extrema (1.000 no mesmo assento) | Disputa contínua: vazão nas 3 execuções | p95 (última) | Trocas de dono antes do prazo |
|---|---|---|---|---|
| `conditional` | 1 vence, 999 recebem 409 | 583, 622 e 640 req/s | 221 ms | 0 em 538 |
| `for_update` | 1 vence, 999 recebem 409 | 504, 653 e 682 req/s | 205 ms | 0 em 548 |
| `redis` | 1 vence, 999 recebem 409 | 632, 763 e 774 req/s | 188 ms | 0 em 534 |

A vantagem do Redis vem de recusar a disputa antes de abrir uma transação no Postgres. Ela não compensa a dependência a mais no caminho da venda, então a decisão se mantém.

## Defeito encontrado

A primeira execução do E1 mostrou reservas sobrepostas. A causa estava no código de Reservas: o prazo do assento era gravado a partir do `Date` do JavaScript, com precisão de milissegundos, enquanto o prazo da reserva ficava com microssegundos no Postgres. O assento vencia até 1 ms antes da reserva, e outra pessoa podia pegá-lo nesse intervalo. Se a primeira reserva fosse paga justamente ali, seria confirmada sem assento.

A correção truncou o prazo em milissegundos no próprio `INSERT`, e um teste de integração garante que reserva e assento vencem no mesmo instante. Depois dela, nenhuma das três estratégias teve troca de dono antes do prazo.
