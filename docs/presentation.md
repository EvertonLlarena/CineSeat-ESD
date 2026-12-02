# Roteiro da apresentação do Projeto 03

Duração exigida: **de 12 a 15 minutos**, com os 5 integrantes. Meta: **14 minutos**, para sobrar margem sem ficar abaixo do mínimo. Os slides ficam fora do repositório, em HTML e PDF, no mesmo estilo dos slides do Projeto 02.

| Tempo | Min | Quem | Conteúdo | Demonstração ao vivo | Apoio |
|---|---|---|---|---|---|
| 0:00 | 2 | Kaique | O problema da estreia e a solução; C4 nível 2; mapa ao vivo com SSE e cache | Dois navegadores: um reserva, e o assento muda no outro | [C4](architecture/c4.md), [ADR-007](adr/ADR-007-sse-live-seat-map.md) |
| 2:00 | 3 | Everton | Quem garante o assento; a SAGA e a recuperação; o E1 e o defeito de 1 ms que ele achou | Compra completa no navegador, com o e-mail no Mailpit | [ADR-001](adr/ADR-001-seat-source-of-truth.md), [ADR-002](adr/ADR-002-orchestrated-saga.md) |
| 5:00 | 3 | Lucas | Pagamento síncrono e Circuit Breaker; as duas ressalvas medidas; canary com rollback | Painel: derrubar o pagamento e ver o circuito abrir e fechar | [ADR-003](adr/ADR-003-sync-payment-async-events.md), [resultados](results.md) |
| 8:00 | 3 | Antonio | Outbox, retry e DLQ; testes de carga e resiliência; resultados dos 6 critérios | Grafana durante uma carga curta; trace da compra no Jaeger | [ADR-004](adr/ADR-004-outbox-polling.md), [ADR-006](adr/ADR-006-retry-dlq-topology.md), [resultados](results.md) |
| 11:00 | 3 | Deivily | Gateway e segurança; CI e supply chain; uso de IA | Verificação da assinatura de uma imagem com Cosign | [ADR-005](adr/ADR-005-gateway-auth.md), README |

## Preparação

- **Ambiente:** subir com `docker compose up --build --detach --wait` antes de começar. Fazer login como administrador (`admin@cineseat.local` / `cineseat-admin`) num navegador e como cliente noutro.
- **Gravação de reserva:** gravar cada demonstração, caso algo falhe ao vivo.
- **Painéis abertos com antecedência:** Grafana em http://localhost:3030, Jaeger em http://localhost:16686 e Mailpit em http://localhost:8025.
- **Ensaio:** ensaiar cronometrando, porque o limite de tempo é rigoroso.
- **Domínio comum:** todos devem conseguir explicar a atualização condicional, o que acontece num timeout de pagamento e por que o circuito não abre com tráfego baixo.

## Perguntas prováveis

- **Por que não usar lock no Redis, se ele foi mais rápido no E1?** Ele coloca o Redis no caminho da venda: se cair, as reservas param, e um lock que vence antes do fim da transação deixa de proteger o assento (ADR-001).
- **O banco único não é ponto único de falha?** Sim, e aceitamos isso: sem ele, deixamos de vender, mas não vendemos errado.
- **O que acontece se o pagamento der timeout?** A reserva fica pendente; depois do prazo, a varredura consulta o pagamento e confirma, ou anula a cobrança antes de liberar o assento. No critério 3, 26 cobranças aprovadas depois do timeout foram confirmadas assim.
- **Por que o circuito não abriu com um único usuário?** Com o timeout de 2 s, um usuário não chega às 10 chamadas na janela de 10 s. Mantivemos o valor para que falhas isoladas não abram o circuito para todos (ADR-003).
- **Como vocês sabem que nenhum evento se perde?** O teste P1 derrubou o RabbitMQ por 50 s durante as compras: os 480 eventos foram publicados depois, e os 240 e-mails saíram uma vez cada.
- **Os números valem para produção?** Não. São de uma única máquina, com o k6 e o sistema disputando recursos. Servem para comparar cenários e mostrar que os critérios se sustentam.
