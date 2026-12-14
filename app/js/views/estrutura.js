/* views/estrutura.js — agrupamentos, clínicas, cadeiras, parâmetros e
   registros de manutenção.
   A tela tem dois níveis, como o modelo: um cartão por AGRUPAMENTO
   ("Clínicas 3 e 4") e, dentro dele, as duas clínicas com a especialidade,
   a faixa de numeração e a grade de cadeiras. O número da cadeira é único
   DENTRO da clínica: as de atendimento seguem a numeração contínua do polo
   (1 a 112), cada pré-clínica numera as suas do 1. A posição dentro da
   clínica é
   n - primeiraCadeira + 1. */
(function (global) {
  'use strict';
  var C = global.Core, S = global.Store, U = global.UI, M = global.Manutencao, A = global.Acesso;

  var filtroManut = 'abertas';

  /* Cada campo de horário tem a sua janela: abrir de madrugada ou fechar de
     manhã não são a mesma coisa. */
  var JANELA_ABERTURA = { min: '06:00', max: '12:00' };
  var JANELA_FECHAMENTO = { min: '12:00', max: '23:30' };

  function render(alvo) {
    if (!S.pode('estrutura.ver')) { alvo.appendChild(U.semPermissao()); return; }
    var e = S.estado;

    alvo.appendChild(C.el('div', { class: 'page-head' }, [
      C.el('div', {}, [
        C.el('h1', { text: 'Estrutura' }),
        C.el('div', { class: 'muted', style: 'font-size:13.5px;margin-top:6px', text: resumoEstrutura() })
      ]),
      S.pode('manutencao.abrir') ? C.el('button', {
        class: 'btn btn-primary', text: 'Registrar manutenção', onclick: escolherCadeira
      }) : null
    ]));

    /* O mockup usa uma coluna de conteúdo elástica e uma trilha de 290px
       para os parâmetros. Em telas estreitas as duas empilham sozinhas —
       por isso flex com quebra, e não a grade fixa de duas colunas. */
    alvo.appendChild(C.el('div', {
      style: 'display:flex;flex-wrap:wrap;align-items:flex-start;gap:36px'
    }, [
      C.el('div', { class: 'stack', style: 'gap:16px;flex:1 1 520px;min-width:0' },
        e.agrupamentos.map(cartaoAgrupamento)),
      C.el('div', { style: 'flex:0 1 290px;min-width:250px' }, parametros())
    ]));

    alvo.appendChild(C.el('div', { style: 'margin-top:44px' }, registros()));
  }

  /* "4 agrupamentos · 8 clínicas · 112 cadeiras · 5 cadeiras em manutenção" */
  /* Ambiente sem cadeira (29/10/2026) não é clínica: conta à parte. */
  function contagemLocais() {
    var cls = S.estado.clinicas.filter(function (c) { return !S.semCadeiras(c); }).length;
    var amb = S.estado.clinicas.length - cls;
    return C.plural(cls, 'clínica', 'clínicas') + (amb ? ' · ' + C.plural(amb, 'ambiente') : '');
  }
  function resumoEstrutura() {
    var e = S.estado;
    return C.plural(e.agrupamentos.length, 'agrupamento') + ' · ' +
      contagemLocais() + ' · ' +
      C.plural(S.totalCadeiras(), 'cadeira') + ' · ' +
      C.plural(totalInterditadas(), 'cadeira') + ' em manutenção';
  }

  function totalInterditadas() {
    return S.estado.clinicas.reduce(function (s, c) { return s + S.cadeirasInterditadas(c.id); }, 0);
  }
  function totalOperantes() {
    return S.estado.clinicas.reduce(function (s, c) { return s + S.cadeirasOperantes(c.id); }, 0);
  }

  /* ── Agrupamento ──────────────────────────────────────────────────── */
  function cartaoAgrupamento(g) {
    var faixa = S.faixaEscopo(g.id, 'ambas');
    var clinicas = S.clinicasDoAgrupamento(g.id);

    return C.el('div', { class: 'card' }, [
      C.el('div', {
        style: 'display:flex;align-items:baseline;justify-content:space-between;gap:12px;flex-wrap:wrap;margin-bottom:14px'
      }, [
        C.el('span', { style: 'font:600 20px var(--font-heading);letter-spacing:-.015em', text: g.nome }),
        C.el('span', { class: 'muted num', style: 'font-size:12px',
          text: S.escopoSemCadeiras(g.id, 'ambas') ? 'sem cadeiras' : 'cadeiras ' + faixa[0] + '–' + faixa[1] })
      ]),
      C.el('div', { style: 'display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:22px' },
        clinicas.map(colunaClinica)),
      S.escopoSemCadeiras(g.id, 'ambas') ? null : C.el('div', { class: 'muted', style: 'font-size:12px;margin-top:14px',
        text: S.pode('manutencao.abrir')
          ? 'Clique numa cadeira para abrir ou consultar o registro de manutenção.'
          : 'Cadeiras riscadas estão em manutenção.' })
    ]);
  }

  function colunaClinica(c) {
    var faixa = S.faixaCadeiras(c.id);
    var interditadas = S.cadeirasInterditadas(c.id);
    /* Ambiente sem cadeira: não há grade nem manutenção de cadeira. A
       reserva é do ambiente inteiro. */
    if (S.semCadeiras(c)) {
      return C.el('div', {}, [
        C.el('div', { style: 'display:flex;align-items:baseline;justify-content:space-between;gap:9px;flex-wrap:wrap' }, [
          C.el('span', { style: 'font:600 14px var(--font-heading);letter-spacing:.03em', text: c.nome }),
          S.pode('estrutura.editar') ? C.el('button', {
            class: 'btn-ghost', text: 'Editar', 'aria-label': 'Editar ' + c.nome,
            onclick: function () { editarClinica(c); }
          }) : null
        ]),
        C.el('div', { class: 'muted', style: 'font-size:12.5px;margin-top:4px',
          text: 'Sem cadeiras · reservado inteiro · ' + c.abertura + '–' + c.fechamento })
      ]);
    }

    var grade = C.el('div', { class: 'chairs compacta' });
    for (var i = 0; i < c.cadeiras; i++) grade.appendChild(botaoCadeira(c, c.primeiraCadeira + i));

    return C.el('div', {}, [
      C.el('div', { style: 'display:flex;align-items:baseline;justify-content:space-between;gap:9px;flex-wrap:wrap' }, [
        C.el('div', { style: 'display:flex;align-items:baseline;gap:9px;flex-wrap:wrap' }, [
          C.el('span', { style: 'font:600 14px var(--font-heading);letter-spacing:.03em', text: c.nome })
        ]),
        S.pode('estrutura.editar') ? C.el('button', {
          class: 'btn-ghost', text: 'Editar',
          'aria-label': 'Editar ' + c.nome,
          onclick: function () { editarClinica(c); }
        }) : null
      ]),
      C.el('div', { class: 'muted', style: 'font-size:12.5px;margin-top:4px',
        text: C.plural(c.cadeiras, 'cadeira') + ' (' + faixa[0] + '–' + faixa[1] + ') · ' +
          c.abertura + '–' + c.fechamento }),
      C.el('div', {
        style: 'display:flex;align-items:baseline;justify-content:space-between;gap:10px;margin:14px 0 8px'
      }, [
        C.el('span', { style: 'font-size:11px;letter-spacing:.08em;text-transform:uppercase;color:var(--muted)',
          text: 'Manutenção' }),
        C.el('span', { class: 'muted', style: 'font-size:11.5px',
          text: interditadas ? interditadas + ' em manutenção' : 'todas operando' })
      ]),
      grade
    ]);
  }

  /* "n" é o número da cadeira DENTRO de `c`: as clínicas de atendimento
     seguem a numeração contínua do polo, cada pré-clínica numera do 1. */
  function botaoCadeira(c, n) {
    var m = S.cadeiraEmManutencao(c.id, n);
    var local = S.localCadeira(n, c);
    return C.el('button', {
      class: 'chair' + (m ? ' manut' : ''),
      text: C.pad(n),
      title: local + ' · ' + (m
        ? m.protocolo + ' · ' + S.rotuloCategoriaManutencao(m.categoria)
        : 'operando'),
      'aria-label': local + (m ? ' · em manutenção' : ' · operando'),
      onclick: function () {
        if (m) fichaManutencao(m);
        else if (S.pode('manutencao.abrir')) M.abrir(c.id, n, function () { global.App.recarregar(); });
        else C.toast(local + ' · operando normalmente.');
      }
    });
  }

  /* ── Escolha da cadeira para o registro de manutenção ──────────────── */
  function escolherCadeira() {
    var e = S.estado;
    if (!e.agrupamentos.length) { C.toast('Nenhum agrupamento cadastrado.'); return; }

    /* Manutenção é de CADEIRA: ambiente sem cadeira não entra na lista. */
    var comCadeiras = e.agrupamentos.filter(function (g) { return !S.escopoSemCadeiras(g.id, 'ambas'); });
    if (!comCadeiras.length) { C.toast('Nenhuma clínica com cadeiras cadastrada.'); return; }
    var f = { agrupamentoId: comCadeiras[0].id, clinicaId: null, cadeira: 0 };
    var seletorClinica = C.el('div');
    var seletorCadeira = C.el('div');
    var resumo = C.el('div', { class: 'preview' });

    /* Só o nome e a faixa: a especialidade saiu de todos os seletores de
       clínica em 05/10/2026 — ao lado do nome, ela passava por disciplina. */
    function opcoesClinica() {
      return S.clinicasDoAgrupamento(f.agrupamentoId).map(function (c) {
        var faixa = S.faixaCadeiras(c.id);
        return { valor: c.id, rotulo: c.nome + ' (' + faixa[0] + '–' + faixa[1] + ')' };
      });
    }

    /* Rótulo em numeração global, com a posição dentro da clínica ao lado:
       quem opera a cadeira conhece as duas leituras. */
    function opcoesCadeira() {
      var c = S.clinica(f.clinicaId), saida = [];
      if (!c) return saida;
      for (var i = 0; i < c.cadeiras; i++) {
        var n = c.primeiraCadeira + i;
        var m = S.cadeiraEmManutencao(c.id, n);
        saida.push({
          valor: String(n),
          rotulo: 'Cadeira ' + C.pad(n) + ' (posição ' + (i + 1) + ' na ' + c.nome + ')' +
            (m ? ' · já em manutenção' : '')
        });
      }
      return saida;
    }

    function desenharClinica() {
      var lista = S.clinicasDoAgrupamento(f.agrupamentoId);
      f.clinicaId = lista.length ? lista[0].id : null;
      C.clear(seletorClinica).appendChild(
        U.campo('Clínica', U.selecao(opcoesClinica(), f.clinicaId, function (v) {
          f.clinicaId = v; desenharCadeira();
        })));
      desenharCadeira();
    }

    function desenharCadeira() {
      var c = S.clinica(f.clinicaId);
      f.cadeira = c ? c.primeiraCadeira : 0;
      C.clear(seletorCadeira).appendChild(
        U.campo('Cadeira', U.selecao(opcoesCadeira(), String(f.cadeira), function (v) {
          f.cadeira = Number(v); desenharResumo();
        }), c ? 'numeração da ' + c.nome + ', de ' + S.faixaCadeiras(c.id).join(' a ') : 'escolha a clínica'));
      desenharResumo();
    }

    /* O que o sistema já sabe sobre a escolha, antes de abrir o formulário:
       o restante (protocolo, criticidade, impacto e histórico) é apurado e
       exibido na própria abertura do registro. */
    function desenharResumo() {
      var c = S.clinica(f.clinicaId);
      var m = f.cadeira ? S.cadeiraEmManutencao(f.clinicaId, f.cadeira) : null;
      C.clear(resumo);
      if (!c || !f.cadeira) {
        resumo.appendChild(C.el('div', { class: 'muted', text: 'Escolha uma cadeira.' }));
        return;
      }
      resumo.appendChild(C.el('div', {}, [
        C.el('b', { text: 'Local · ' }), S.localCadeira(f.cadeira, S.clinica(f.clinicaId))
      ]));
      resumo.appendChild(C.el('div', { class: 'muted', style: 'margin-top:4px',
        text: m
          ? 'Já existe o registro ' + m.protocolo + ', aberto há ' + C.decorrido(m.abertoEm) +
            '. Continuar abre a ficha em vez de um novo registro.'
          : 'Cadeira operando · ' + C.plural(S.cadeirasOperantes(c.id), 'cadeira operante', 'cadeiras operantes') +
            ' em ' + c.nome + ' antes da interdição.' }));
    }

    desenharClinica();

    U.modal({
      titulo: 'Registrar manutenção',
      subtitulo: 'Escolha a cadeira que será interditada',
      largura: '620px',
      conteudo: C.el('div', { class: 'stack' }, [
        C.el('div', { class: 'grid-fields' }, [
          U.campo('Agrupamento', U.selecao(comCadeiras.map(function (g) {
            return { valor: g.id, rotulo: g.nome };
          }), f.agrupamentoId, function (v) { f.agrupamentoId = v; desenharClinica(); })),
          seletorClinica,
          seletorCadeira
        ]),
        resumo
      ]),
      acoes: [
        C.el('button', { class: 'btn btn-outline', text: 'Cancelar', onclick: U.fecharModal }),
        C.el('button', {
          class: 'btn btn-primary', text: 'Continuar',
          onclick: function () {
            if (!f.clinicaId || !f.cadeira) { C.toast('Escolha a cadeira.'); return; }
            var existente = S.cadeiraEmManutencao(f.clinicaId, f.cadeira);
            var clinicaId = f.clinicaId, cadeira = f.cadeira;
            U.fecharModal();
            if (existente) fichaManutencao(existente);
            else M.abrir(clinicaId, cadeira, function () { global.App.recarregar(); });
          }
        })
      ]
    });
  }

  /* ── Clínica ──────────────────────────────────────────────────────── */
  function editarClinica(c) {
    if (!S.pode('estrutura.editar')) { C.toast('Seu perfil não altera a estrutura.'); return; }
    /* 'cadeiras' não entra: o tamanho varia por clínica (14 nas de
       atendimento, 70 e 20 nas pré-clínicas), mas mexer nele deslocaria a
       numeração global das seguintes — S.atualizarClinica nem aceita o
       campo, e o porquê está lá. */
    var f = { nome: c.nome, abertura: c.abertura, fechamento: c.fechamento };
    var faixa = S.faixaCadeiras(c.id);

    U.modal({
      titulo: 'Editar ' + c.nome,
      subtitulo: S.nomeAgrupamento(c.agrupamentoId),
      largura: '620px',
      conteudo: C.el('div', {}, [
        C.el('div', { class: 'grid-fields' }, [
          U.campo('Nome', C.el('input', { class: 'input', value: f.nome,
            oninput: function (ev) { f.nome = ev.target.value; } })),
          U.campo('Abertura', U.hora(f.abertura, function (v) { f.abertura = v; }, JANELA_ABERTURA),
            'entre ' + JANELA_ABERTURA.min + ' e ' + JANELA_ABERTURA.max),
          U.campo('Fechamento', U.hora(f.fechamento, function (v) { f.fechamento = v; }, JANELA_FECHAMENTO),
            'entre ' + JANELA_FECHAMENTO.min + ' e ' + JANELA_FECHAMENTO.max)
        ]),
        C.el('div', { class: 'alert', style: 'margin-top:16px',
          text: S.semCadeiras(c)
            ? 'Ambiente sem cadeiras: a reserva é sempre do ambiente inteiro.'
            : 'As cadeiras desta clínica são numeradas de ' + faixa[0] + ' a ' + faixa[1] +
              '. A quantidade é fixa em ' + C.plural(c.cadeiras, 'cadeira') + '.' })
      ]),
      acoes: [
        C.el('button', { class: 'btn btn-outline', text: 'Cancelar', onclick: U.fecharModal }),
        C.el('button', {
          class: 'btn btn-primary', text: 'Salvar',
          onclick: function () {
            if (!f.nome.trim()) { C.toast('O nome da clínica é obrigatório.'); return; }
            if (!f.abertura || !f.fechamento) { C.toast('Informe a abertura e o fechamento.'); return; }
            if (C.toMin(f.fechamento) <= C.toMin(f.abertura)) {
              C.toast('O fechamento precisa ser depois da abertura.'); return;
            }
            S.atualizarClinica(c.id, { nome: f.nome.trim(), abertura: f.abertura, fechamento: f.fechamento });
            U.fecharModal(); C.toast(f.nome.trim() + ' atualizada.'); global.App.recarregar();
          }
        })
      ]
    });
  }

  /* ── Parâmetros ───────────────────────────────────────────────────── */
  function pill(texto, variante) {
    return C.el('span', { class: 'badge ' + (variante || 'soft'), text: texto });
  }

  /* Faixa em horas quando fecha uma hora cheia, em minutos abaixo disso.
     C.fmtHoras já traz o sufixo " h" e a vírgula decimal do pt-BR. */
  function rotuloFaixa(min) {
    return min >= 60 ? C.fmtHoras(min / 60) : min + ' min';
  }

  /* Quem cancela um registro é o perfil que tem a permissão — não um
     literal na tela. */
  function perfisCom(permissao) {
    var nomes = A.PERFIS.filter(function (p) {
      return A.permissoesDe(p.id).indexOf(permissao) !== -1;
    }).map(function (p) { return p.nome.toLowerCase(); });
    if (!nomes.length) return 'ninguém';
    if (nomes.length === 1) return nomes[0];
    return nomes.slice(0, -1).join(', ') + ' e ' + nomes[nomes.length - 1];
  }

  function rotuloPeriodo(e) {
    if (!C.dataValida(e.semestre.inicio) || !C.dataValida(e.semestre.fim)) {
      return 'não definido';
    }
    return C.fmtDiaAno(e.semestre.inicio) + ' – ' + C.fmtDiaAno(e.semestre.fim);
  }

  function parametros() {
    var e = S.estado, p = e.parametros;
    var editar = S.pode('estrutura.editar');
    return C.el('div', {}, [
      C.el('h5', { text: 'Parâmetros', style: 'margin-bottom:14px' }),
      C.el('div', { class: 'stack', style: 'gap:0' }, [
        U.kv('Semestre', pill(e.periodoLetivo, 'soft')),
        U.kv('Período letivo', rotuloPeriodo(e)),
        /* Não existe mais uma faixa do polo: as de atendimento são contínuas
           e cada pré-clínica recomeça no 1. A faixa de cada uma está no
           cartão dela, logo acima. */
        U.kv('Numeração das cadeiras', pill('por clínica', 'soft')),
        U.kv('Estrutura', C.plural(e.agrupamentos.length, 'agrupamento') + ' · ' +
          contagemLocais() + ' · ' +
          C.plural(S.totalCadeiras(), 'cadeira')),
        U.kv('Cadeiras operantes', totalOperantes() + ' de ' + S.totalCadeiras()),
        U.kv('Ocupação nas duas clínicas', pill('permitida', 'conjunta')),
        /* Desde 05/10/2026 a reserva é por quantidade: várias cabem na mesma
           clínica e no mesmo horário. O que este parâmetro bloqueia é a MESMA
           cadeira em duas reservas. */
        U.kv('Reserva de cadeiras', pill('por quantidade', 'soft')),
        U.kv('Mesma cadeira em duas reservas', pill(p.bloquearSobreposicao ? 'bloqueada' : 'permitida',
          p.bloquearSobreposicao ? 'neutral' : 'warn')),
        U.kv('Faixa mínima', pill(rotuloFaixa(p.faixaMinimaMin), 'soft')),
        U.kv('Cancelamento', pill(perfisCom('agenda.cancelarQualquer'), 'neutral')),
        U.kv('Motivo na manutenção', pill(p.exigirMotivoManutencao ? 'obrigatório' : 'opcional',
          p.exigirMotivoManutencao ? 'neutral' : 'warn')),
        /* Liga/desliga direto na linha, sem passar pelo modal: é uma chave de
           uma volta, e a coordenação precisa conseguir virar na hora.
           `exige` é capturado antes do clique de propósito — `p` é a mesma
           referência de estado.parametros, e ler no handler daria o valor já
           trocado. */
        (function () {
          var exige = S.exigirAprovacao();
          return U.kv('Ocupação do professor', C.el('span', { class: 'row', style: 'gap:10px' }, [
            pill(exige ? 'exige aprovação' : 'direta', exige ? 'neutral' : 'warn'),
            editar ? C.el('button', {
              class: 'chip-btn', text: exige ? 'Desligar' : 'Ligar',
              title: exige
                ? 'Desligar: o professor volta a registrar ocupação direto, sem passar pela coordenação.'
                : 'Ligar: a ocupação do professor passa a ser pedido e só vale depois de a coordenação aprovar.',
              onclick: function () {
                S.atualizarParametros({ exigirAprovacaoProfessor: !exige });
                C.toast(!exige
                  ? 'Ocupação do professor passa a exigir aprovação.'
                  : 'Professor volta a registrar ocupação direto.');
                global.App.recarregar();
              }
            }) : null
          ]));
        })(),
        /* Aviso por e-mail ao professor coordenador (25/11/2026). Ausência no
           banco vale desligado. Ligar confirma antes: é a partir daí que
           mensagem sai para fora do sistema. */
        (function () {
          var liga = global.Avisos.ligado();
          return U.kv('Aviso por e-mail ao professor', C.el('span', { class: 'row', style: 'gap:10px' }, [
            pill(liga ? 'ligado' : 'desligado', liga ? 'warn' : 'neutral'),
            editar ? C.el('button', {
              class: 'chip-btn', text: liga ? 'Desligar' : 'Ligar',
              title: liga
                ? 'Desligar: ninguém mais recebe e-mail de confirmação ou alteração de reserva.'
                : 'Ligar: o professor coordenador passa a receber e-mail quando a reserva dele é confirmada, alterada ou cancelada por outra pessoa.',
              onclick: function () { trocarEnvioDeEmail(liga); }
            }) : null
          ]));
        })(),
        editar ? servidorDeEmail() : null
      ]),
      editar ? C.el('button', {
        class: 'btn btn-outline', style: 'margin-top:18px', text: 'Ajustar parâmetros', onclick: editarParametros
      }) : null,
      /* Backup e virada (10/12/2026): só a coordenação. */
      editar ? C.el('div', { style: 'margin-top:28px' }, [
        C.el('h5', { text: 'Fim de semestre', style: 'margin-bottom:8px' }),
        C.el('div', { class: 'muted', style: 'font-size:12.5px;line-height:1.5;margin-bottom:12px',
          text: 'O backup guarda tudo o que está no banco em um arquivo. A virada limpa reservas e disciplinas para o semestre seguinte.' }),
        C.el('div', { class: 'row', style: 'gap:10px;flex-wrap:wrap' }, [
          C.el('button', { class: 'btn btn-outline', text: 'Baixar backup', onclick: function (ev) {
            var b = ev.currentTarget;
            b.disabled = true; b.textContent = 'Lendo o banco…';
            baixarBackup().then(function () { b.disabled = false; b.textContent = 'Baixar backup'; });
          } }),
          C.el('button', { class: 'btn btn-outline', text: 'Virar semestre', onclick: virarSemestre })
        ])
      ]) : null
    ]);
  }

  /* ── Backup e virada de semestre ──────────────────────────────────────
     O backup lê o SERVIDOR, não o cache: o cache é traduzido e deixa de
     fora o que a tela não usa (índices, matrículas, ocupação quebrada). */
  function salvarArquivo(nome, texto) {
    var blob = new Blob([texto], { type: 'application/json;charset=utf-8' });
    var url = URL.createObjectURL(blob);
    var a = C.el('a', { href: url, download: nome });
    document.body.appendChild(a); a.click(); document.body.removeChild(a);
    setTimeout(function () { URL.revokeObjectURL(url); }, 2000);
  }

  function totalDocumentos(backup) {
    var t = 0;
    Object.keys(backup.contagens).forEach(function (k) { t += backup.contagens[k]; });
    return t;
  }

  /* Devolve a promessa do backup (ou null, se a leitura falhou). */
  function baixarBackup() {
    if (!S.pode('estrutura.editar')) { C.toast('Seu perfil não baixa o backup.'); return global.Promise.resolve(null); }
    return global.Nuvem.lerBackup().then(function (colecoes) {
      var backup = S.montarBackup(colecoes);
      var nome = S.nomeDoBackup(backup);
      salvarArquivo(nome, JSON.stringify(backup, null, 1));
      backup.arquivo = nome;
      C.toast('Backup baixado: ' + C.plural(totalDocumentos(backup), 'documento') + '.');
      return backup;
    }, function (e) {
      C.toast('Não foi possível ler o banco para o backup: ' + ((e && e.message) || 'falha de rede ou de permissão'));
      return null;
    });
  }

  function virarSemestre() {
    if (!S.pode('estrutura.editar')) { C.toast('Seu perfil não vira o semestre.'); return; }
    var f = { backup: null, plano: null, inicio: '', fim: '', periodo: '', confirmacao: '', rodando: false };
    var area = C.el('div', { style: 'font-size:13.5px;line-height:1.6' });

    U.modal({
      titulo: 'Virar semestre',
      subtitulo: 'Semestre atual: ' + (S.estado.periodoLetivo || '—') + ' · ' + rotuloPeriodo(S.estado),
      largura: '640px',
      conteudo: area,
      acoes: [C.el('button', { class: 'btn btn-outline', text: 'Fechar', onclick: function () {
        if (f.rodando) { C.toast('Espere a virada terminar.'); return; }
        U.fecharModal(); global.App.recarregar();
      } })]
    });
    passoBackup();

    function passoBackup() {
      C.clear(area).appendChild(C.el('div', {}, [
        C.el('p', { style: 'margin:0 0 12px' }, [
          'A virada apaga as ', C.el('b', { text: 'reservas que terminam antes do novo semestre' }),
          ' (recorrentes, pontuais, pedidos e excluídas) e as ', C.el('b', { text: 'disciplinas que ficarem sem reserva' }),
          ', com o vínculo dos professores. O que já foi lançado para o novo semestre fica. Não há desfazer além do backup.'
        ]),
        C.el('p', { class: 'muted', style: 'margin:0 0 16px' },
          'Primeiro passo: baixar o backup de tudo o que está no banco agora. A prévia e a virada usam esse mesmo retrato.'),
        C.el('button', { class: 'btn btn-primary', text: 'Baixar backup e ver a prévia', onclick: function (ev) {
          var b = ev.currentTarget;
          b.disabled = true; b.textContent = 'Lendo o banco…';
          baixarBackup().then(function (backup) {
            if (!backup) { b.disabled = false; b.textContent = 'Baixar backup e ver a prévia'; return; }
            f.backup = backup;
            passoPrevia();
          });
        } })
      ]));
    }

    function linha(rotulo, valor, nota) {
      return C.el('div', { class: 'row', style: 'justify-content:space-between;gap:12px;padding:3px 0;border-bottom:1px solid var(--line-soft)' }, [
        C.el('span', {}, [rotulo, nota ? C.el('span', { class: 'muted', style: 'font-size:12px', text: ' · ' + nota }) : null]),
        C.el('b', { text: String(valor) })
      ]);
    }

    function passoPrevia() {
      var botao = C.el('button', { class: 'btn btn-perigo', text: 'Virar semestre', disabled: true, onclick: executar });
      var dicaConfirma = C.el('small', { class: 'muted', style: 'font-size:11.5px' });
      var previa = C.el('div', { style: 'margin:18px 0' });
      var campoPeriodo = C.el('input', { class: 'input', type: 'text', placeholder: 'ex.: 2027.1',
        oninput: function (ev) { f.periodo = ev.target.value.trim(); conferir(); } });

      /* A prévia depende do início do novo semestre: sai o que termina
         antes dele. Redesenha só quando o início muda. */
      function desenharPrevia() {
        C.clear(previa);
        if (!C.dataValida(f.inicio)) {
          f.plano = null;
          previa.appendChild(C.el('div', { class: 'muted', text: 'Informe o início do novo semestre para ver o que sai e o que fica.' }));
          return;
        }
        var p = f.plano = S.planoDeVirada(f.backup, f.inicio);
        var s = p.sai, k = p.fica;
        if (!p.semestreAcabou && p.encontrosPorVir) {
          previa.appendChild(C.el('div', { class: 'alert', style: 'margin-bottom:14px',
            text: 'O semestre ' + (p.semestreAtual.periodoLetivo || '') + ' vai até ' +
              (C.dataValida(p.semestreAtual.fim) ? C.fmtDiaAno(p.semestreAtual.fim) : '—') + ' e ainda tem ' +
              C.plural(p.encontrosPorVir, 'encontro') + ' por vir antes de ' + C.fmtDiaAno(f.inicio) +
              '. Virar agora tira esses encontros da agenda.' }));
        }
        previa.appendChild(C.el('div', { style: 'display:flex;flex-wrap:wrap;gap:24px' }, [
          C.el('div', { style: 'flex:1 1 250px' }, [
            C.el('h5', { text: 'Sai · termina antes de ' + C.fmtDiaAno(f.inicio), style: 'margin-bottom:6px' }),
            linha('Reservas e pedidos', s.reservas.total),
            linha('recorrentes', s.reservas.recorrentes),
            linha('pontuais', s.reservas.pontuais),
            linha('pedidos não aprovados', s.reservas.pedidos),
            linha('das quais excluídas', s.reservas.excluidas),
            linha('Entradas nos índices', s.itensIndice),
            linha('Disciplinas sem reserva', s.disciplinas, s.graduacao + ' graduação · ' + s.pos + ' pós'),
            linha('com professores vinculados', s.comProfessores)
          ]),
          C.el('div', { style: 'flex:1 1 250px' }, [
            C.el('h5', { text: 'Fica', style: 'margin-bottom:6px' }),
            linha('Reservas a partir de ' + C.fmtDia(f.inicio), k.reservas.total,
              k.reservas.total ? k.reservas.recorrentes + ' recorrentes · ' + (k.reservas.pontuais + k.reservas.pedidos) + ' pontuais' : ''),
            linha('Entradas nos índices', k.itensIndice),
            linha('Disciplinas usadas por elas', k.disciplinas),
            linha('Acessos', k.autorizados),
            linha('Agrupamentos', k.agrupamentos),
            linha('Clínicas e ambientes', k.clinicas),
            linha('Parâmetros', k.config),
            linha('Manutenções', k.manutencoes, k.manutencoesAbertas + ' abertas'),
            linha('Nomes nas cadeiras', k.atribuicoes),
            linha('Turmas', k.turmas, 'legado'),
            linha('Alunos', k.alunos, 'legado'),
            linha('Matrículas', k.matriculas, 'legado')
          ])
        ]));
      }

      function conferir() {
        var palavra = 'VIRAR ' + (f.periodo || '…');
        dicaConfirma.textContent = 'Digite exatamente: ' + palavra;
        var ok = !!f.plano && C.dataValida(f.inicio) && C.dataValida(f.fim) && f.fim > f.inicio &&
          /^\d{4}\.[12]$/.test(f.periodo) && f.periodo !== S.estado.periodoLetivo &&
          f.confirmacao === palavra && !f.rodando;
        botao.disabled = !ok;
      }

      C.clear(area).appendChild(C.el('div', {}, [
        C.el('div', { class: 'muted', style: 'font-size:12.5px;margin-bottom:14px' },
          'Backup baixado: ' + f.backup.arquivo + ' · ' + C.plural(totalDocumentos(f.backup), 'documento') +
          '. Confira o arquivo na pasta de downloads antes de virar.'),
        C.el('div', { class: 'grid-fields' }, [
          U.campo('Início do novo semestre', C.el('input', { class: 'input', type: 'date',
            oninput: function (ev) {
              f.inicio = ev.target.value;
              if (!f.periodo || f.periodoSugerido === f.periodo) {
                f.periodo = f.periodoSugerido = S.periodoDaData(f.inicio);
                campoPeriodo.value = f.periodo;
              }
              desenharPrevia();
              conferir();
            } })),
          U.campo('Fim do novo semestre', C.el('input', { class: 'input', type: 'date',
            oninput: function (ev) { f.fim = ev.target.value; conferir(); } })),
          U.campo('Semestre', campoPeriodo, 'ano.1 ou ano.2')
        ]),
        previa,
        C.el('div', { class: 'grid-fields' }, [
          C.el('label', { class: 'fld' }, [
            C.el('span', { text: 'Confirmação' }),
            C.el('input', { class: 'input', type: 'text', autocomplete: 'off',
              oninput: function (ev) { f.confirmacao = ev.target.value.trim(); conferir(); } }),
            dicaConfirma
          ])
        ]),
        C.el('div', { class: 'row', style: 'justify-content:flex-end;margin-top:18px' }, botao)
      ]));
      desenharPrevia();
      conferir();
    }

    function executar() {
      if (f.rodando) return;
      f.rodando = true;
      var progresso = C.el('div', { class: 'muted', text: 'Começando…' });
      C.clear(area).appendChild(C.el('div', {}, [
        C.el('p', { style: 'margin:0 0 10px' }, 'Virando para ' + f.periodo + '. Não feche esta janela.'),
        progresso
      ]));
      S.executarVirada(f.plano, { periodoLetivo: f.periodo, inicio: f.inicio, fim: f.fim }, function (t) {
        progresso.textContent = t;
      }).then(function (r) {
        f.rodando = false;
        if (r.ok) {
          C.clear(area).appendChild(C.el('div', {}, [
            C.el('p', { style: 'margin:0 0 8px' }, [C.el('b', { text: 'Semestre ' + f.periodo + ' aberto.' })]),
            C.el('p', { class: 'muted', style: 'margin:0' },
              C.plural(r.feito.ocupacoes, 'reserva apagada', 'reservas apagadas') + ' · ' +
              C.plural(r.feito.indices, 'índice conferido', 'índices conferidos') + ' · ' +
              C.plural(r.feito.disciplinas, 'disciplina apagada', 'disciplinas apagadas') + '. ' +
              'Período: ' + C.fmtDiaAno(f.inicio) + ' – ' + C.fmtDiaAno(f.fim) + '.')
          ]));
          return;
        }
        /* Falha parcial: o que já saiu não volta (está no backup). Rodar de
           novo relê o banco e termina o resto. */
        var permissao = r.codigo === 'permission-denied';
        C.clear(area).appendChild(C.el('div', {}, [
          C.el('div', { class: 'alert', style: 'margin-bottom:12px', text:
            'A virada parou na etapa "' + r.etapa + '": ' + r.mensagem +
            (permissao ? ' O servidor recusou por permissão: é a Security Rule, não tente contornar.' : '') }),
          r.etapa === 'conferência' ? null : C.el('p', { class: 'muted', style: 'margin:0 0 14px' },
            'Já feito: ' + r.feito.ocupacoes + ' reservas, ' + r.feito.indices + ' índices, ' +
            r.feito.disciplinas + ' disciplinas. Tentar de novo continua de onde parou.'),
          r.etapa === 'conferência' ? null : C.el('button', { class: 'btn btn-perigo', text: 'Tentar de novo', onclick: executar })
        ]));
      });
    }
  }

  /* Ligado sem servidor configurado não envia nada, e isso precisa estar
     escrito na tela: "ligado" sozinho prometeria o que não acontece. */
  function servidorDeEmail() {
    var estado = C.el('span', {}, pill('conferindo', 'neutral'));
    var botao = C.el('button', {
      class: 'chip-btn', text: 'Enviar teste', style: 'display:none',
      title: 'Manda um e-mail de teste só para você, com o aviso ligado ou desligado.',
      onclick: function () {
        botao.disabled = true;
        botao.textContent = 'Enviando…';
        global.Avisos.testar().then(function () { botao.disabled = false; botao.textContent = 'Enviar teste'; });
      }
    });
    global.Avisos.situacao().then(function (s) {
      C.clear(estado).appendChild(pill(!s ? 'sem resposta' : s.configurado ? 'pronto' : 'não configurado',
        s && s.configurado ? 'neutral' : 'warn'));
      if (s && s.configurado) botao.style.display = '';
      else if (s) estado.title = 'Falta na Vercel: ' + s.faltando.concat(s.invalidas).join(', ');
    });
    return U.kv('Servidor de e-mail', C.el('span', { class: 'row', style: 'gap:10px' }, [estado, botao]));
  }

  function trocarEnvioDeEmail(estavaLigado) {
    if (!S.pode('estrutura.editar')) { C.toast('Seu perfil não altera os parâmetros.'); return; }
    function gravar() {
      S.atualizarParametros({ enviarEmails: !estavaLigado });
      C.toast(estavaLigado ? 'Aviso por e-mail desligado.' : 'Aviso por e-mail ligado.');
      global.App.recarregar();
    }
    if (estavaLigado) { gravar(); return; }
    var alerta = C.el('div', {});
    global.Avisos.situacao().then(function (s) {
      if (s && s.configurado) return;
      alerta.appendChild(C.el('div', { class: 'alert', style: 'margin-top:14px', text:
        'O servidor de e-mail ainda não está configurado: mesmo ligado, nada sai até as variáveis entrarem na Vercel.' }));
    });
    U.confirmar({
      titulo: 'Ligar o aviso por e-mail',
      rotulo: 'Ligar',
      conteudo: C.el('div', {}, [
        C.el('p', { style: 'margin:0' }, [
          'O professor coordenador passa a receber e-mail quando ',
          C.el('b', { text: 'outra pessoa' }),
          ' confirma, recusa, altera, cancela, exclui ou recupera uma reserva dele.'
        ]),
        C.el('p', { class: 'muted', style: 'margin:12px 0 0' },
          'Vale do próximo clique em diante, para quem recarregar a página. O que já aconteceu não gera e-mail.'),
        alerta
      ])
    }, gravar);
  }

  function editarParametros() {
    if (!S.pode('estrutura.editar')) { C.toast('Seu perfil não altera os parâmetros.'); return; }
    var e = S.estado;
    /* Estado já gravado com data vazia geraria NaN/NaN/NaN na tela e, pior,
       trancaria o formulário na validação nova. Cai para hoje. */
    var ini = C.dataValida(e.semestre.inicio) ? e.semestre.inicio : C.hojeISO();
    var fim = C.dataValida(e.semestre.fim) && e.semestre.fim > ini
      ? e.semestre.fim
      : C.addDays(ini, 18 * 7 - 3); /* 18 semanas letivas, como a semente */

    var f = {
      faixaMinimaMin: e.parametros.faixaMinimaMin,
      bloquearSobreposicao: e.parametros.bloquearSobreposicao,
      inicio: ini, fim: fim
    };

    U.modal({
      titulo: 'Parâmetros do semestre',
      largura: '620px',
      conteudo: C.el('div', {}, [
        C.el('div', { class: 'grid-fields' }, [
          U.campo('Início do semestre', C.el('input', { class: 'input', type: 'date', value: f.inicio,
            oninput: function (ev) { f.inicio = ev.target.value; } })),
          U.campo('Fim do semestre', C.el('input', { class: 'input', type: 'date', value: f.fim,
            oninput: function (ev) { f.fim = ev.target.value; } })),
          U.campo('Faixa mínima', U.selecao([30, 60, 90, 120].map(function (m) {
            return { valor: String(m), rotulo: rotuloFaixa(m) };
          }), String(f.faixaMinimaMin), function (v) { f.faixaMinimaMin = Number(v); })),
          U.campo('Mesma cadeira em duas reservas', U.selecao([
            { valor: 'sim', rotulo: 'Bloqueada' }, { valor: 'nao', rotulo: 'Permitida' }
          ], f.bloquearSobreposicao ? 'sim' : 'nao', function (v) { f.bloquearSobreposicao = v === 'sim'; }))
        ]),
        (C.dataValida(e.semestre.inicio) && C.dataValida(e.semestre.fim)) ? null
          : C.el('div', { class: 'alert', style: 'margin-top:16px',
            text: 'O semestre gravado estava sem data válida. Os campos vieram preenchidos com uma sugestão — confira antes de salvar.' })
      ]),
      acoes: [
        C.el('button', { class: 'btn btn-outline', text: 'Cancelar', onclick: U.fecharModal }),
        C.el('button', {
          class: 'btn btn-primary', text: 'Salvar',
          onclick: function () {
            if (!C.dataValida(f.inicio) || !C.dataValida(f.fim)) {
              C.toast('Informe datas válidas para o início e o fim do semestre.'); return;
            }
            if (f.fim <= f.inicio) { C.toast('O fim do semestre precisa ser depois do início.'); return; }
            S.atualizarParametros({ faixaMinimaMin: f.faixaMinimaMin, bloquearSobreposicao: f.bloquearSobreposicao });
            S.atualizarSemestre(f.inicio, f.fim);
            U.fecharModal(); C.toast('Parâmetros atualizados.'); global.App.recarregar();
          }
        })
      ]
    });
  }

  /* ── Registros de manutenção ──────────────────────────────────────── */
  function registros() {
    var todos = S.estado.manutencoes.slice().sort(function (a, b) { return b.abertoEm.localeCompare(a.abertoEm); });
    var lista = todos.filter(function (m) {
      return filtroManut === 'todas' || (filtroManut === 'abertas' ? m.status === 'aberta' : m.status === 'encerrada');
    });

    var seg = C.el('div', { class: 'seg' }, ['abertas', 'encerradas', 'todas'].map(function (f) {
      return C.el('button', {
        type: 'button', class: filtroManut === f ? 'on' : '',
        text: f.charAt(0).toUpperCase() + f.slice(1),
        onclick: function () { filtroManut = f; global.App.recarregar(); }
      });
    }));

    var caixa = C.el('div', {}, C.el('div', {
      style: 'display:flex;align-items:flex-end;justify-content:space-between;gap:16px;flex-wrap:wrap;margin-bottom:16px'
    }, [
      C.el('div', {}, [
        C.el('h5', { text: 'Registros de manutenção' }),
        C.el('div', { class: 'muted', style: 'font-size:12.5px;margin-top:2px',
          text: 'todo registro exige motivo; protocolo, impacto e histórico são gerados pelo sistema' })
      ]),
      seg
    ]));

    if (!lista.length) { caixa.appendChild(U.vazio('Nenhum registro nesta condição.')); return caixa; }

    var tabela = C.el('table', { class: 'table' }, [
      C.el('thead', {}, C.el('tr', {}, [
        C.el('th', { text: 'Protocolo' }), C.el('th', { text: 'Local' }),
        C.el('th', { text: 'Motivo' }), C.el('th', { text: 'Criticidade' }),
        C.el('th', { text: 'Aberto' }), C.el('th', { text: 'Previsão' }),
        C.el('th', { text: 'Situação' }), C.el('th', { class: 'right', text: '' })
      ]))
    ]);
    var corpo = C.el('tbody');
    lista.forEach(function (m) {
      corpo.appendChild(C.el('tr', {}, [
        C.el('td', { class: 'num', style: 'font-weight:600;font-size:12.5px', text: m.protocolo }),
        C.el('td', { style: 'font-size:12.5px', text: S.localCadeira(m.cadeira, S.clinica(m.clinicaId)) }),
        C.el('td', {}, [
          C.el('div', { text: S.rotuloCategoriaManutencao(m.categoria) }),
          C.el('div', { class: 'muted', style: 'font-size:12px;max-width:340px',
            text: m.motivo.length > 76 ? m.motivo.slice(0, 76) + '…' : m.motivo })
        ]),
        C.el('td', {}, U.badgeCriticidade(m.criticidade)),
        C.el('td', { style: 'font-size:12.5px' }, [
          C.el('div', { text: C.fmtCarimbo(m.abertoEm) }),
          C.el('div', { class: 'muted', text: S.nomePessoa(m.abertoPor) })
        ]),
        C.el('td', { class: 'num', style: 'font-size:12.5px',
          text: m.previsaoRetorno ? C.fmtDia(m.previsaoRetorno) : '—' }),
        C.el('td', {}, m.status === 'aberta'
          ? C.el('span', { class: 'badge warn', text: 'há ' + C.decorrido(m.abertoEm) })
          : C.el('span', { class: 'badge ok', text: 'encerrada' })),
        C.el('td', { class: 'right', style: 'white-space:nowrap' }, [
          C.el('button', { class: 'btn-ghost', text: 'Ficha', onclick: function () { fichaManutencao(m); } }),
          m.status === 'aberta' && S.pode('manutencao.encerrar') ? C.el('button', {
            class: 'btn-ghost', style: 'margin-left:12px', text: 'Encerrar',
            onclick: function () { M.encerrar(m, function () { global.App.recarregar(); }); }
          }) : null
        ])
      ]));
    });
    tabela.appendChild(corpo);
    /* A coluna "Local" traz agrupamento, clínica e cadeira: em tela estreita
       a tabela rola dentro da própria caixa, sem empurrar a página. */
    caixa.appendChild(C.el('div', { class: 'rolagem-x' }, tabela));
    return caixa;
  }

  function fichaManutencao(m) {
    U.modal({
      titulo: 'Manutenção · cadeira ' + C.pad(m.cadeira),
      subtitulo: S.localCadeira(m.cadeira, S.clinica(m.clinicaId)) + ' · ' + m.protocolo,
      largura: '660px',
      conteudo: M.ficha(m),
      acoes: [
        C.el('button', { class: 'btn btn-outline', text: 'Fechar', onclick: U.fecharModal }),
        m.status === 'aberta' && S.pode('manutencao.encerrar') ? C.el('button', {
          class: 'btn btn-primary', text: 'Encerrar manutenção',
          onclick: function () { U.fecharModal(); M.encerrar(m, function () { global.App.recarregar(); }); }
        }) : null
      ]
    });
  }

  global.ViewEstrutura = { render: render };
})(window);
