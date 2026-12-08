# RTC-02 — Precisão na persistência RTC

**Data:** 2026-12-06  
**Tipo:** correção de precisão na conversão/persistência  
**Parecer:** **PRONTO PARA AUDITORIA INDEPENDENTE**  
**RTC-03:** **não iniciada**

Escopo respeitado: sem alteração de `calcularTributosRtc.js`, emissores, XML, SEFAZ, `database.js`, schema/migrations ou fluxo de vendas. Banco oficial não acessado nesta sprint.

---

## 1. Causa raiz

1. **`deCentavos` / `deEscala4` usavam aritmética `Number`** (`Math.trunc`, `%`) na reconstrução pública, divergindo do contrato RTC-01 (reconstrução via dígitos/`BigInt`).
2. **Validação de escala** já rejeitava excesso com tolerância `1e-8`, mas faltava alinhamento explícito com RTC-01 (ruído binário, `-0`, `SafeInteger` antes da checagem de casas) e cobertura de regressão contra a saída aprovada do cálculo.
3. **Risco de round-trip:** sem testes que consumissem `calcularTributosRtc` → `paraCentavos`/`paraEscala4` → `de*`, a compatibilidade com limites RTC-01 não estava comprovada.

---

## 2. Arquivos alterados (esta sprint)

| Arquivo | Papel |
| --- | --- |
| `backend/services/fiscal/rtc/persistirTributosRtc.js` | `paraCentavos`, `paraEscala4`, `deCentavos`, `deEscala4` |
| `tests/fiscal/rtc/persistir-tributos-rtc.test.js` | Regressões de precisão (bloco sem banco) + helpers |
| `auditoria/RTC-02/RELATORIO-PRECISAO-PERSISTENCIA.md` | Este relatório |

`calcularTributosRtc.js` **não** foi alterado nesta sprint (permanece o aprovado na RTC-01).

---

## 3. Correção aplicada

| Ponto | Antes | Depois |
| --- | --- | --- |
| `paraCentavos` | `SafeInteger` após checagem de casas | `SafeInteger` antes; `-0` → `0`; mesma tolerância `1e-8` |
| `paraEscala4` | rejeição 5ª casa | idem + `-0` → `0`; comentário/contrato alinhados a RTC-01 |
| `deCentavos` / `deEscala4` | `Number` + `Math.trunc` / `%` | `BigInt` + string decimal (borda pública); aceita `bigint` do driver |
| Persistência | INTEGER via helpers | Continua persistindo **somente** `Number.isSafeInteger` |

Regras mantidas:

- monetário: no máximo 2 casas; alíquota/redução: no máximo 4  
- quinta casa real (ex.: `0.12345`) → `PARAMETRO_INVALIDO`  
- ruído binário (`0.1+0.2`, `12.3456`, `0.1*0.1`) aceito  
- sem `Number.EPSILON` e sem `toFixed` no módulo  

---

## 4. Evidências matemáticas

| Entrada | Escala | Resultado |
| --- | --- | --- |
| `0.12345` | 4 | rejeitado (`\|1234.5 − 1235\| = 0.5 > 1e-8`) |
| `12.3456` | 4 | `123456` (diff ~1.5e-11) |
| `0.1+0.2` | 2 | `30` centavos |
| `1.005` | 2 | rejeitado (meia unidade) |
| RTC-01: base red. `9999989999.99` × `12.3456%` | 2 | `1234558765.44` → `123455876544` centavos (`SafeInteger`) |
| Round-trip RTC-01 → persistência → `de*` | — | igualdade estrita nos campos monetários e alíquotas do caso de compatibilidade |

---

## 5. Testes

```bash
node --test tests/fiscal/rtc/persistir-tributos-rtc.test.js
```

**Resultado: 23/23 pass** (suite completa do arquivo).

Inclui bloco novo **sem banco**:

- ruído vs excesso de casas (`paraCentavos` / `paraEscala4`)  
- reconstrução `BigInt` (`deCentavos` / `deEscala4`)  
- compatibilidade com saída RTC-01  
- ausência de `EPSILON` / `toFixed` no fonte  

Os testes preexistentes de schema/idempotência (banco temporário isolado do harness) continuam verdes; nenhum acesso ao banco oficial.

---

## 6. Fora de escopo (confirmado)

- Alteração de `calcularTributosRtc.js`  
- Emissores NF-e/NFC-e, XML, SEFAZ  
- `database.js`, schema, migrations  
- Integração ao fluxo de vendas  
- RTC-03  

---

## 7. Pedido ao Tech Lead

Auditar o diff de `persistirTributosRtc.js` + testes de persistência.  
**Não avançar para RTC-03 sem aprovação explícita.**
