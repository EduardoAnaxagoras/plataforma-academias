import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useLocation } from 'wouter';
import { api, ApiError } from '../../lib/api';
import { cpfMask, phoneMask, isValidCPF, onlyDigits, todayISO } from '../../lib/format';
import { Button, Card, Field, useToast } from '../../ui';
import { useSession } from '../session';
import { EnrollFields, emptyEnroll, enrollPayload, BackLink } from '../components';

function age(birth: string) {
  if (!birth) return null;
  const t = todayISO();
  let a = Number(t.slice(0, 4)) - Number(birth.slice(0, 4));
  if (t.slice(5) < birth.slice(5)) a--;
  return a;
}

export default function NewMember() {
  const s = useSession();
  const qc = useQueryClient();
  const toast = useToast();
  const [, navigate] = useLocation();
  const [f, setF] = useState({ name: '', cpf: '', email: '', phone: '', birthDate: '', guardianName: '', guardianCpf: '', medicalCertUntil: '', homeUnitId: s.unitId ?? s.units[0]?.id ?? '', notes: '' });
  const [withEnroll, setWithEnroll] = useState(true);
  const [enroll, setEnroll] = useState(emptyEnroll());
  const [touched, setTouched] = useState(false);
  const [serverErr, setServerErr] = useState<string | null>(null);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => setF({ ...f, [k]: e.target.value });

  const a = age(f.birthDate);
  const minor = a !== null && a < 18;
  const errors = {
    name: f.name.trim().length < 3 ? 'Informe o nome completo' : null,
    cpf: !isValidCPF(f.cpf) ? 'CPF inválido' : null,
    guardianName: minor && !f.guardianName.trim() ? 'Obrigatório para menor de idade' : null,
    guardianCpf: minor && !isValidCPF(f.guardianCpf) ? 'CPF do responsável inválido' : null,
    plan: withEnroll && !enroll.planId ? 'Escolha um plano' : null,
    terms: withEnroll && !enroll.terms ? 'Confirme o aceite dos termos' : null,
  };
  const hasErrors = Object.values(errors).some(Boolean);

  const m = useMutation({
    mutationFn: () => api.post('/api/members', {
      ...f, cpf: onlyDigits(f.cpf), guardianCpf: f.guardianCpf ? onlyDigits(f.guardianCpf) : null,
      birthDate: f.birthDate || null, medicalCertUntil: f.medicalCertUntil || null, email: f.email || null,
      enrollment: withEnroll ? enrollPayload(enroll) : undefined,
    }),
    onSuccess: (r: any) => {
      toast('Aluno cadastrado', 'ok');
      qc.invalidateQueries({ queryKey: ['members'] });
      qc.invalidateQueries({ queryKey: ['dashboard'] });
      navigate(`/alunos/${r.id}`);
    },
    onError: (e) => setServerErr(e instanceof ApiError ? e.message : 'Erro ao salvar'),
  });

  function submit(e: React.FormEvent) {
    e.preventDefault();
    setTouched(true);
    setServerErr(null);
    if (!hasErrors) m.mutate();
  }
  const err = (k: keyof typeof errors) => (touched ? errors[k] : null);

  return (
    <form className="stack" onSubmit={submit} noValidate style={{ maxWidth: 860 }}>
      <div>
        <BackLink href="/alunos">Alunos</BackLink>
        <h1>Novo aluno</h1>
      </div>
      <Card title="Dados pessoais">
        <div className="col" style={{ gap: 14 }}>
          <Field label="Nome completo" error={err('name')}><input className="input" value={f.name} onChange={set('name')} autoFocus aria-invalid={!!err('name')} /></Field>
          <div className="grid grid-2">
            <Field label="CPF" error={err('cpf')}><input className="input mono" inputMode="numeric" value={f.cpf} onChange={(e) => setF({ ...f, cpf: cpfMask(e.target.value) })} placeholder="000.000.000-00" aria-invalid={!!err('cpf')} /></Field>
            <Field label="Data de nascimento" hint={a !== null ? `${a} anos` : undefined}><input className="input" type="date" value={f.birthDate} onChange={set('birthDate')} max={todayISO()} /></Field>
            <Field label="Celular (WhatsApp)"><input className="input" inputMode="tel" value={f.phone} onChange={(e) => setF({ ...f, phone: phoneMask(e.target.value) })} placeholder="(11) 90000-0000" /></Field>
            <Field label="E-mail"><input className="input" type="email" value={f.email} onChange={set('email')} /></Field>
            <Field label="Unidade principal">
              <select className="select" value={f.homeUnitId} onChange={set('homeUnitId')}>{s.units.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select>
            </Field>
            <Field label="Atestado médico válido até" hint="Opcional"><input className="input" type="date" value={f.medicalCertUntil} onChange={set('medicalCertUntil')} /></Field>
          </div>
          {minor && (
            <div className="card card-pad" style={{ background: 'var(--warn-soft)', borderColor: 'transparent' }}>
              <div style={{ fontWeight: 600, color: 'var(--warn)', marginBottom: 10 }}>Menor de idade: o contrato precisa do responsável legal</div>
              <div className="grid grid-2">
                <Field label="Nome do responsável" error={err('guardianName')}><input className="input" value={f.guardianName} onChange={set('guardianName')} /></Field>
                <Field label="CPF do responsável" error={err('guardianCpf')}><input className="input mono" value={f.guardianCpf} onChange={(e) => setF({ ...f, guardianCpf: cpfMask(e.target.value) })} /></Field>
              </div>
            </div>
          )}
          <Field label="Observações" hint="Restrições, lesões, objetivos…"><textarea className="input" value={f.notes} onChange={set('notes')} /></Field>
        </div>
      </Card>

      <Card title="Matrícula" actions={<label className="check" style={{ fontSize: 13 }}><input type="checkbox" checked={withEnroll} onChange={(e) => setWithEnroll(e.target.checked)} /> Matricular agora</label>}>
        {withEnroll ? (
          <>
            <EnrollFields value={enroll} onChange={setEnroll} unitId={f.homeUnitId} />
            {touched && (errors.plan || errors.terms) && <div className="err" style={{ color: 'var(--bad)', fontSize: 13, marginTop: 10 }}>{errors.plan ?? errors.terms}</div>}
          </>
        ) : <p className="muted">O aluno será cadastrado sem plano. Dá para matricular depois pela ficha.</p>}
      </Card>

      {serverErr && <div className="alert bad" role="alert">{serverErr}</div>}
      <div className="row end">
        <Button type="button" onClick={() => history.back()}>Cancelar</Button>
        <Button variant="primary" size="lg" loading={m.isPending}>Cadastrar aluno</Button>
      </div>
    </form>
  );
}
