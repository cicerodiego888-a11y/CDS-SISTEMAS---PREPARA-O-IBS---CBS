# Evidência XSD + assinatura (isolada)

## Pré-assinatura

- Arquivo: `evidencias/01-xml-nfce-sem-assinatura.xml`
- Resultado: `XSD_OK_SEM_ASSINATURA` (`.NET System.Xml.Schema`)
- Único aviso esperado: ausência de `Signature` / `infNFeSupl`

## Pós-assinatura

- Arquivo: `evidencias/03-xml-nfce-assinada-isolada.xml`
- Resultado: `XSD_OK`
- DigestValue: ver `evidencias/04-digest-value.txt` / `05-xsd-pos-assinatura.json`
- Certificado: RSA autofirmado de homologação local (**não** A1 produção)
- **Transmitido à SEFAZ:** não

## Observação

Neste host, `python`/`lxml` estavam indisponíveis (stub Windows Store). O validador CDS passou a usar fallback `.NET` via PowerShell sem alterar a política de “não transmitir”.
