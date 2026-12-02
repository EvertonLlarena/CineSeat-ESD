# ADR-006: Retry com filas de atraso e DLQ nas notificações

**Status:** aceito · **Data:** 02/12/2026

## Contexto

O serviço de Notificações consome `reservation.confirmed` e `reservation.cancelled` e envia um e-mail para cada um. O provedor de e-mail pode falhar por alguns segundos ou de forma permanente, e o mesmo evento pode chegar mais de uma vez, porque o Outbox entrega pelo menos uma vez ([ADR-004](ADR-004-outbox-polling.md)).

Três problemas precisam de resposta:

- uma falha temporária não pode perder o e-mail;
- uma falha permanente não pode travar a fila;
- uma entrega repetida não pode enviar um segundo e-mail.

## Decisão

**Topologia no RabbitMQ**, declarada pelo próprio serviço ao iniciar:

```mermaid
flowchart LR
    exchange{{"cineseat.events<br/>(topic)"}} -- "reservation.confirmed<br/>reservation.cancelled" --> main["notifications.reservation-events"]
    main -- "falhou: tentativa 1" --> r1["notifications.retry.5000ms<br/>TTL 5 s"]
    main -- "falhou: tentativa 2" --> r2["notifications.retry.30000ms<br/>TTL 30 s"]
    main -- "falhou: tentativa 3" --> r3["notifications.retry.120000ms<br/>TTL 2 min"]
    r1 -- "TTL vence" --> main
    r2 -- "TTL vence" --> main
    r3 -- "TTL vence" --> main
    main -- "falhou depois da 3ª" --> dlq["notifications.dlq"]
    dlq -- "POST /admin/dlq/replay" --> main
```

- **Retry por fila de atraso:** quando o envio falha, o consumidor publica a mensagem na fila de retry seguinte e confirma a original. A fila tem TTL e, quando ele vence, devolve a mensagem à fila principal (dead-letter para a fila principal). O cabeçalho `x-attempt` conta as tentativas, e `x-last-error` guarda o último erro.
- **Atrasos:** 5 s, 30 s e 2 min, configuráveis por `RETRY_DELAYS_MS`. O nome de cada fila inclui o atraso, então mudar os valores nunca colide com uma fila existente.
- **DLQ:** depois da última tentativa, a mensagem vai para `notifications.dlq` e fica lá até alguém decidir reprocessá-la.
- **Reprocessamento:** `POST /admin/dlq/replay`, pelo gateway, só para administradores e com um botão no painel de demonstração, devolve as mensagens da DLQ à fila principal com o contador zerado.
- **Consumidor idempotente:** o `event_id` é gravado em `processed_events` na mesma transação do envio. Um evento já registrado é confirmado sem enviar nada. Se o envio falha, a transação é desfeita, e o registro também, para que a próxima tentativa envie.
- **Mensagem inválida:** um evento que não passa no contrato vai direto para a DLQ, sem tentativas.

## Alternativas consideradas

| Alternativa | Por que não foi escolhida |
|---|---|
| Plugin de mensagens atrasadas do RabbitMQ | Uma fila só, mas exige um plugin fora da imagem oficial |
| `nack` com reenfileiramento imediato | Repete na hora, sem atraso, e uma falha permanente vira um laço infinito |
| Retry dentro do processo, com espera | A mensagem fica presa no consumidor, e uma queda do serviço perde a contagem |
| Kafka com tópico de retry | Infraestrutura desproporcional para um único consumidor |

## Consequências

- **Positivas:** falhas temporárias se resolvem sozinhas; as permanentes ficam isoladas e visíveis, com a profundidade da DLQ no painel do Grafana; entregas repetidas não duplicam e-mails.
- **Negativas:**
  - Uma fila por atraso.
  - O reprocessamento da DLQ é manual.
  - O e-mail é enviado antes do commit da transação. Se o banco falhar exatamente entre o envio e o commit, a próxima tentativa envia de novo. Aceitamos esse caso raro: um e-mail duplicado é melhor que um perdido.

## Validação

Resultados completos em [docs/results.md](../results.md). Teste P2, com os atrasos encurtados para 2, 4 e 8 s:

- **Falha temporária:** a primeira tentativa falhou e foi para a fila de retry. Com o envio de volta, o e-mail chegou uma vez, e a DLQ ficou vazia.
- **Falha permanente:** depois de 3 retries, a mensagem foi para a DLQ com `x-attempt: 3` e o erro registrado, sem nenhum e-mail enviado.
- **Reprocessamento:** com o envio de volta, o replay entregou o e-mail.
- **Duplicata:** a mesma mensagem publicada de novo foi descartada, e continuou havendo um único e-mail.
- **Broker fora do ar:** no P1, os 240 e-mails foram enviados uma vez cada, depois que o broker voltou.
