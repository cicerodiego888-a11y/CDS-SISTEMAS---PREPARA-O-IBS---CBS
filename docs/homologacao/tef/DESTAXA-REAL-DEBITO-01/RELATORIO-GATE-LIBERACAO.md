# DESTAXA — Liberação pontual do gate financeiro

**Data:** 2026-12-07  
**Autorização PO:** liberar para o operador fazer **1×** débito CRT R$ 1,00 no CDS PDV  
**Cursor executa a venda:** **Não**  
**Resultado:** **GATE NÃO HABILITADO** — impedimentos concretos (sem improvisar)

Evidência: `EVIDENCIA-GATE-LIBERACAO.json`

---

## 1. Confirmações solicitadas

| Check | Status |
| --- | --- |
| Processo Electron / CDS PDV | **AUSENTE** — nenhum `electron` / `electron-erp` em execução |
| Banco oficial `dados` | Path oficial intacto (precheck RO anterior); **não alterado** nesta etapa |
| NativeHost + DLL + PinPad + bootstrap | **NÃO COMPROVADO** — depende do PDV em execução |
| `OPERACOES_REAIS_PERMITIDAS` | Continua **somente `CRT`** — **não ampliada** |
| Gate global env | **OFF** (process/user/machine vazios) — **não ligado** |

---

## 2. Arquitetura: uso único + valor

| Mecanismo | Uso único? | Valor R$ 1,00? | Só CRT/débito? | Adequado ao pedido? |
| --- | --- | --- | --- | --- |
| `DESTAXA_REAL_TRANSACTION_ENABLED=1` | **Não** — permanece aberto até alguém desligar | Sim (adapter homologação) | Sim (allowlist CRT) | **Não** — viola itens 4 e 7 |
| `emitirAutorizacaoExcepcional` (gate **OFF**) | **Sim** — ISSUED→CONSUMED; `retryAllowed: false` | Fixo 100 centavos | CRT + débito; PIX/crédito/estorno proibidos no registro | **Sim**, após Host/PinPad confirmados |

Regra do PO: *se a arquitetura não permitir restrição de uso único e valor, não improvisar nem deixar o gate aberto globalmente.*

**Conclusão:** ligar o gate global seria improvisação insegura. O caminho suportado é a **autorização excepcional one-shot com gate OFF**. Ela **não foi emitida** nesta etapa porque Electron/Host/PinPad ainda não estão comprovados na sessão atual.

---

## 3. Estado do gate (confirmação)

```text
DESTAXA_REAL_TRANSACTION_ENABLED = (ausente) → habilitado=false
OPERACOES_REAIS_PERMITIDAS       = ["CRT"]
autorizacao excepcional ISSUED   = não emitida nesta etapa
venda automática Cursor          = não
```

---

## 4. Impedimentos concretos

1. **CDS PDV / Electron não está em execução** — não há “processo/sessão atual” ao qual amarrar a liberação.
2. **NativeHost, DLL, PinPad e bootstrap** não puderam ser confirmados.
3. **Gate global não foi ligado** de propósito: não garante uso único nem desligamento automático após a primeira tentativa (incluindo timeout/inconclusivo).

---

## 5. O que o operador precisa para a liberação correta

1. Abrir o CDS PDV no banco `dados` e deixar Host/PinPad VALIDATED.
2. Com gate global **OFF**, emitir **uma** `autorizacao excepcional` (CRT / R$ 1,00 / débito).
3. Operador realiza **uma** venda no PDV; o consumo ISSUED→CONSUMED bloqueia nova tentativa.
4. Não ligar `DESTAXA_REAL_TRANSACTION_ENABLED=1` para este cenário.

Banco, chave, migrations e evidências históricas: **não alterados**.
