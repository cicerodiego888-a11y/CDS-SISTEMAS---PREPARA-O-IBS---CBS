# Solicitação sanitizada — consulta oficial Destaxa / adquirente

**Modelo:** alinhado a `docs/homologacao/tef/TEF-DESTAXA-51.18/CONSULTA-FORMAL-DESTAXA.md` (natureza só investigativa — sem pedir cancelamento/estorno/FINALIZE/retry).  
**Uso:** copiar e enviar ao canal oficial de suporte Destaxa (ou adquirente), sem anexar PAN, senha, dumps completos de payload criptografado ou chaves.

**Assunto:** Consulta de resultado financeiro — tentativa PDV débito R$ 1,00 em 01/12/2026 (~11:58–12:01 BRT) — sem NSU no PDV

---

Prezados,

Solicitamos **consulta oficial de status** de uma tentativa de pagamento iniciada pelo PDV (aplicação comercial CDS), para confirmar o **resultado financeiro na Destaxa/adquirente**.

### Dados da tentativa

| Campo | Valor |
|-------|--------|
| Data | 01/12/2026 |
| Janela aproximada (BRT) | 11:58:05 – 12:01:07 |
| Valor | R$ 1,00 |
| Modalidade | Débito à vista |
| Operação PDV | CRT / Cartão Vender |
| Referência interna PDV | TEF id **13** / venda id **83** |
| Idempotency key (prefixo) | `pdv-op-58182…` (chave completa disponível sob canal seguro, se necessário) |
| Client | V$PagueClient 5.0.0 / DLL Destaxa ~1.83 |
| Sessão Client (log) | `vspg-id-839aab6c` |
| Terminal PinPad | GERTEC PPC-930 (COM4) |
| Cloud observada no log | `app-partner.destaxa.cloud:60410` — houve `Configura Transacao` após leitura do cartão |

### O que o PDV observou (local)

- Solicitação de cartão atendida; cartão lido (VISA ELECTRON).  
- Em seguida o Client permaneceu em processamento.  
- Após ~120 s aguardando a aplicação comercial, o Client registrou timeout e retorno operacional **78** (“cancelada pela Aplicação Comercial”).  
- No registro do PDV: **sem NSU** e **sem código de autorização**; estado local **pendente / inconclusivo (UNKNOWN)**.  
- **Não** tratamos o código 78 como prova de ausência de cobrança na adquirente.

### Pedido

Informar, com base nos sistemas Destaxa/adquirente, qual das situações se aplica a esta tentativa:

1. **Aprovação** financeira (com NSU / autorização / comprovante, se houver);  
2. **Negação ou cancelamento** financeiro efetivo;  
3. **Ausência de transação financeira** (tentativa não chegou a gerar cobrança);  
4. **Ainda inconclusivo** no provedor (pendente de conciliação interna).

Agradecemos retorno com identificadores oficiais (NSU, autorização, status, horário UTC/BRT) para orientação do procedimento no PDV **sem nova cobrança** até o desfecho.

Atenciosamente,  
[Operador / suporte CDS]
