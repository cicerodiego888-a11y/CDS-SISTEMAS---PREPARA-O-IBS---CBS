# DESTAXA-CPF-12 — CPF não aparece no DANFE NFC-e

**Data:** 2026-12-18  
**Autorização:** proprietário do projeto  
**Evidência de campo:** cupom de homologação sem CPF (venda `VND-AGT-20261218120452-756` / id 241)  
**Tipo:** correção de propagação fiscal (PDV → venda → XML `<dest>` → DANFE)

---

## Veredito

O CPF confirmado no PinPad **não era gravado** na venda no fluxo sequencial (F10 / aguardando TEF). Sem `vendas.cpf_cnpj_nota`, a montagem da NFC-e **não gerava** o grupo `<dest><CPF>`, e o DANFE (que lê a coluna / XML) imprimia sem identificação do consumidor.

Causa raiz **não** é layout do DANFE: o template já tinha seção `CPF/CNPJ do Consumidor`. O documento fiscal autorizado da venda 241 está **sem** `<dest>` — documentos históricos **não** foram alterados.

---

## Diagnóstico (caminho completo)

| Etapa | Resultado na venda 241 (18/12/2026 12:04) |
|---|---|
| 1. `window.__pdvCpfConsumidorVenda` | Coleta PinPad + confirmação UI OK (CPF-11) |
| 2. `dados.cpf_cnpj_nota` no payload sequencial | **Ausente** — `montarPayloadVendaAguardandoTefSequencialPdv` não enviava o campo |
| 3. `vendas.cpf_cnpj_nota` | **`null`** |
| 4. Recuperação para emissão (`carregarVenda` / `v.*`) | Sem CPF |
| 5–6. Montagem / XML | **`SEM_DEST`** — sem `<dest><CPF>` |
| 7. XML autorizado | Sem identificação do destinatário (inalterado) |
| 8. DANFE | Layout OK; `consumidorDoc` vazio |

Leitura somente do banco oficial `mercadao.db` (sem UPDATE):

```text
id=241 codigo=VND-AGT-20261218120452-756
cpf_cnpj_nota=null  nota=1000113 autorizada  dest_xml=SEM_DEST
```

---

## Causa raiz

1. **Primária:** `montarPayloadVendaAguardandoTefSequencialPdv()` persistia a venda ao abrir o recebimento **sem** `cpf_cnpj_nota`, embora o unitário (`finalizarVendaPdv`) já enviasse o campo.
2. **Reforço:** `confirmar-tef` também não reenviava o CPF — se a coleta ocorresse após a persistência F10, a coluna continuava vazia até a emissão.
3. DANFE já renderizava CPF quando havia dado; fallback de leitura do `<dest>` do XML autorizado foi adicionado por resiliência (sem alterar XML).

---

## Correção

| Arquivo | Mudança |
|---|---|
| `frontend/pdv/js/pdv.js` | Payload sequencial inclui `cpf_cnpj_nota`; `confirmarVendaComTefPdv` reenvia o CPF da sessão |
| `backend/services/vendas/VendaAguardandoTefService.js` | Persiste CPF normalizado na inserção; sincroniza CPF do body **antes** da NFC-e (unitário e multi-TEF), sem sobrescrever documento diferente |
| `backend/services/pdv/pdvCpfConsumidorLogica.js` | Helpers: normalização, decisão de sync, extração de CPF do XML (leitura) |
| `backend/services/fiscal/danfe.js` | `consumidorDoc`: coluna da venda → fallback `<dest>` do XML autorizado |
| `tests/tef/destaxa-cpf12-danfe-cpf-consumidor.test.js` | **Novo** — 11 critérios isolados |

**Não alterado:** CRT, PIX, assinatura, ordem de tags fiscais, migrations, banco oficial, XMLs já autorizados.

---

## XML antes / depois (fixture mascarado)

**Antes (equivalente à venda 241):** sem bloco destinatário.

```xml
<!-- evidencias/xml-sem-dest.xml — trecho -->
</emit>
    <!-- sem <dest> -->
    <det nItem="1">
```

**Depois (fixture isolada, CPF mascarado):**

```xml
<dest>
  <CPF>529***24725</CPF>
  <indIEDest>9</indIEDest>
</dest>
```

Arquivos: `evidencias/xml-sem-dest.xml`, `evidencias/xml-com-dest-cpf-mascarado.xml`.

---

## Evidência visual DANFE (fixture)

Arquivo: `evidencias/danfe-com-cpf-fixture.html`

Trecho renderizado:

```text
CPF/CNPJ do Consumidor: 529.982.247-25
```

*(Fixture de homologação de código — **não** declara cupom fiscal real reemitido.)*

---

## Testes executados

```text
node tests/tef/destaxa-cpf12-danfe-cpf-consumidor.test.js
→ 11 ok, 0 falha(s)

node tests/tef/destaxa-cpf04-consumidor-config-fiscal.test.js
→ 14 ok, 0 falha(s)
```

Critérios cobertos em fixture: persistência no payload sequencial, sync na confirmação, XML com/sem `<dest>`, DANFE com CPF / fallback XML / sem CPF, campo fiscal único teclado/PinPad.

---

## Critérios de aceite

| # | Critério | Status |
|---|---|---|
| 1 | CPF PinPad permanece associado à venda | Corrigido (payload + sync) |
| 2 | Recuperação na finalização / confirmação TEF | Corrigido |
| 3 | XML com CPF em `<dest>` quando aplicável | Corrigido (novas emissões) |
| 4 | DANFE apresenta CPF | Corrigido (quando há dado) |
| 5 | Venda sem CPF imprime normalmente | OK (teste) |
| 6 | CPF não vaza entre vendas | Sync não sobrescreve conflito; limpeza de sessão inalterada |
| 7 | Teclado e PinPad → mesmo campo | OK |
| 8 | CRT / PIX inalterados | OK (sem mudança nesses módulos) |
| 9 | NFC-e sem consumidor permanece compatível | OK (sem `<dest>` quando vazio) |

---

## Documentos fiscais históricos

- Venda **241** / NFC-e **1000113**: XML autorizado **não** foi modificado, retransmitido, cancelado nem inutilizado.
- Nenhuma migration ou escrita no banco oficial nesta entrega.
- Reimpressão do cupom **241** continuará sem CPF no DANFE (XML sem `<dest>`); novas vendas com CPF confirmado passam a gravar e exibir.

---

## Homologação fiscal real

**Não declarada.** Provas desta entrega são fixtures/testes isolados + leitura diagnóstica. Validação em loja (PinPad → NFC-e → cupom impresso) permanece com o proprietário após deploy do PDV/backend.
