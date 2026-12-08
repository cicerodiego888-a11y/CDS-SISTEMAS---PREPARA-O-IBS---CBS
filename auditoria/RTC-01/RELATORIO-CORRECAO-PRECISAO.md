# RTC-01-CORREÇÃO — Precisão numérica

**Data:** 2026-12-06  
**Tipo:** correção de precisão do contrato de cálculo  
**Parecer para Tech Lead:** **PRONTO PARA AUDITORIA INDEPENDENTE**  
**RTC-02:** **não iniciado** (aguarda aprovação)

Escopo respeitado: sem emissores NF-e/NFC-e, sem XML, sem banco, sem SEFAZ, sem migrations.

---

## 1. Arquivos alterados

| Arquivo | Papel |
| --- | --- |
| `backend/services/fiscal/rtc/calcularTributosRtc.js` | Pipeline numérico do contrato RTC-01 |
| `tests/fiscal/rtc/calcular-tributos-rtc.test.js` | Contrato de cálculo + regressões de precisão |
| `auditoria/RTC-01/RELATORIO-CORRECAO-PRECISAO.md` | Este relatório (entrega) |

Diff de código restrito aos dois arquivos autorizados do cálculo.

---

## 2. Causa raiz

1. **Validação/conversão em float frágil:** `casasCompativeis` / `exigirNumero` usavam `Math.round((valor + Number.EPSILON) * fator) / fator`. `Number.EPSILON` não escala com a magnitude e reintroduz float na borda de entrada.
2. **`toFixed` na escala:** `paraEscala` usava `Number(valor).toFixed(casas)`, com arredondamento half-even incompatível com o contrato (metade para cima) em valores binariamente inexatos.
3. **Produto intermediário inseguro em `Number`:** no limite do contrato (`baseCentavos × aliquotaEscala4`), o produto ultrapassa `Number.MAX_SAFE_INTEGER` e perde dígitos se calculado em float. A aritmética de componente/redução já estava em BigInt; a correção remove o restante do caminho float na validação e na reconstrução de alíquotas.

---

## 3. Correção aplicada

| Antes | Depois |
| --- | --- |
| `exigirNumero` → float com EPSILON | `exigirEscala` → BigInt na escala (2 ou 4 casas) |
| `paraEscala` via `toFixed` | `paraEscala` via `abs×10^casas` + rejeição se `\|bruto − round\| > 1e-8` |
| Alíquotas/redução recirculavam como float | Escala BigInt até o cálculo; `deEscala`/`deCentavos` só na saída |
| Produtos de componente/redução | Permanecem `BigInt` + `dividirMeioParaCima` (metade para cima) |

Regras explícitas mantidas:

- base: 2 casas; alíquota/redução: 4 casas  
- excesso de casas → `PARAMETRO_INVALIDO` (sem arredondamento silencioso)  
- componente/redução/total → centavos com metade para cima em inteiros  
- ruído binário (`0.1+0.2`, `0.1*0.1`) aceito; `1.005` / `12.34565` rejeitados  

---

## 4. Testes

Comando:

```bash
node --test tests/fiscal/rtc/calcular-tributos-rtc.test.js
```

Resultado: **28/28 pass** (RTC-01 + RTC-04 no mesmo arquivo).

Cobertura nova/reforçada:

- ausência de epsilon de ponto flutuante / `toFixed` / `Math.round((valor+` no fonte  
- ruído binário vs excesso real de casas  
- limites de alíquota/redução (0 / 100 / 99.9999 / 0.0001)  
- prova de regressão: produto `Number` inseguro no limite × resultado BigInt estável  
- metade para cima no limite (`9999999999.99 × 0.0001%` → `10000.00`)  

---

## 5. Fora de escopo (confirmado)

- Integração com emissores NF-e/NFC-e  
- XML, schema, migrations, banco oficial/temporário  
- Envio SEFAZ  
- RTC-02 e demais módulos  

---

## 6. Pedido ao Tech Lead

Auditar o diff de `calcularTributosRtc.js` + testes RTC-01.  
**Não avançar para RTC-02 sem aprovação explícita.**
