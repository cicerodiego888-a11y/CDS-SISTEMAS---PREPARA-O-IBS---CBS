/**
 * Controle do modo Fiscal / Não Fiscal
 * O estado fiscal é global; a configuração define somente quem pode alterá-lo.
 */

function loadF12Admin() {
    if (typeof F12PolicyResolver === 'undefined') {
        $('#page-content').html(`
            <div class="alert alert-warning">
                <i class="fas fa-exclamation-triangle"></i>
                F12PolicyResolver não carregado. Recarregue a página.
            </div>
        `);
        return;
    }

    renderF12AdminPage();
}

async function renderF12AdminPage() {
    try {
        const info = await F12PolicyResolver.obterInfo();
        if (!info || typeof info.estadoGlobal !== 'boolean') {
            throw new Error('Estado global do F12 não confirmado pelo servidor.');
        }
        const controle = info.controle;

        const html = `
            <div class="card mb-3 border-0 shadow-sm">
                <div class="card-body py-3">
                    <h4 class="mb-1">
                        <i class="fas fa-toggle-on text-primary"></i> Controle do modo Fiscal
                    </h4>
                    <p class="text-muted small mb-0">
                        O estado é global e compartilhado por todo o CDS, incluindo ERP e PDV.
                    </p>
                </div>
            </div>

            <div class="card mb-3">
                <div class="card-header">
                    Quem pode alterar o modo Fiscal / Não Fiscal?
                </div>
                <div class="card-body">
                    <label class="d-block mb-3">
                        <input type="radio" name="f12_controle" value="OPERADOR"
                            ${controle === 'OPERADOR' ? 'checked' : ''}
                            onchange="mudarControleF12('OPERADOR')">
                        <strong>Operador do Caixa — altera o estado global</strong>
                        <small class="d-block text-muted ms-4 mt-1">
                            Operadores autorizados podem alterar o estado global do F12. A mudança afeta todo o CDS.
                        </small>
                    </label>
                    <label class="d-block">
                        <input type="radio" name="f12_controle" value="ADMINISTRADOR"
                            ${controle === 'ADMINISTRADOR' ? 'checked' : ''}
                            onchange="mudarControleF12('ADMINISTRADOR')">
                        <strong>Somente Administrador</strong>
                        <small class="d-block text-muted ms-4 mt-1">
                            Somente administradores autorizados podem alterar o estado global.
                        </small>
                    </label>
                </div>
            </div>

            ${renderEstadoGlobalF12(info)}
        `;

        $('#page-content').html(html);
    } catch (err) {
        console.error('Erro ao carregar F12 Admin:', err);
        $('#page-content').html(`
            <div class="alert alert-danger">
                <i class="fas fa-exclamation-circle"></i>
                Erro ao carregar configuração: ${err.message}
            </div>
        `);
    }
}

function renderEstadoGlobalF12(info) {
    const ativo = info.estadoGlobal === true;
    return `
        <div class="card mb-3">
            <div class="card-header">Estado global atual — ERP e PDV</div>
            <div class="card-body">
                <div class="form-check form-switch">
                    <input class="form-check-input" type="checkbox" id="global_ativo"
                        ${ativo ? 'checked' : ''}
                        ${info.podeAlterar === true ? '' : 'disabled'}
                        onchange="salvarEstadoGlobalF12(this.checked)">
                    <label class="form-check-label" for="global_ativo" id="global_label">
                        ${ativo ? 'ON' : 'OFF'}
                    </label>
                </div>
            </div>
        </div>
    `;
}

async function mudarControleF12(controle) {
    const escopo = controle === 'ADMINISTRADOR' ? 'TODOS' : null;
    await persistirModeloF12(controle, escopo);
}

async function persistirModeloF12(controle, escopo) {
    try {
        const result = typeof F12PolicyResolver.definirModelo === 'function'
            ? await F12PolicyResolver.definirModelo(controle, escopo)
            : { success: false, error: 'Resolver indisponível' };

        if (!result.success) {
            alert(`Erro: ${result.error || 'Falha ao salvar'}`);
            loadF12Admin();
            return;
        }

        window.dispatchEvent(new Event('cds:f12-policy-alterada'));
        showNotification(result.mensagem || 'Controle atualizado', 'success');
        setTimeout(() => loadF12Admin(), 400);
    } catch (err) {
        console.error('Erro ao salvar controle F12:', err);
        alert('Erro ao salvar controle F12');
        loadF12Admin();
    }
}

async function salvarEstadoGlobalF12(ativo) {
    try {
        const result = await F12PolicyResolver.definirEstadoGlobal(ativo);
        if (result.success) {
            window.dispatchEvent(new Event('cds:f12-policy-alterada'));
            const label = document.getElementById('global_label');
            if (label) label.textContent = ativo ? 'ON' : 'OFF';
            showNotification('Estado global atualizado para ERP e PDV', 'success');
        } else {
            alert(`Erro: ${result.error}`);
            loadF12Admin();
        }
    } catch (err) {
        console.error('Erro ao salvar estado geral:', err);
        alert('Erro ao salvar estado');
        loadF12Admin();
    }
}

