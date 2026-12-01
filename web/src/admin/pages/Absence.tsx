import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { api } from '../../lib/api';
import { addDaysISO, todayISO, date } from '../../lib/format';
import { Button, Card, Field, useToast, errMsg } from '../../ui';

/** Funcionário avisa que vai faltar: a dona vê o impacto contra a lotação prevista. */
export default function Absence() {
  const toast = useToast();
  const [d, setD] = useState(addDaysISO(todayISO(), 1));
  const [reason, setReason] = useState('');
  const [sent, setSent] = useState<string[]>([]);
  const m = useMutation({
    mutationFn: () => api.post('/api/staff/absences', { date: d, reason: reason || undefined }),
    onSuccess: () => { toast('Ausência avisada. A gerência já foi informada.', 'ok'); setSent([...sent, d]); setReason(''); },
    onError: (e) => toast(errMsg(e), 'bad'),
  });
  return (
    <div className="stack" style={{ maxWidth: 520 }}>
      <div className="page-head"><div><h1>Avisar ausência</h1><p>Avise com antecedência para a gerência ajustar a escala.</p></div></div>
      <Card>
        <div className="col" style={{ gap: 14 }}>
          <Field label="Dia em que vai faltar"><input className="input" type="date" min={todayISO()} value={d} onChange={(e) => setD(e.target.value)} /></Field>
          <Field label="Motivo" hint="Opcional. Só a gerência vê."><input className="input" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Consulta médica, curso…" /></Field>
          <Button variant="primary" size="lg" loading={m.isPending} onClick={() => m.mutate()}>Avisar</Button>
          {sent.length > 0 && <div className="alert ok">Avisado para: {sent.map(date).join(', ')}</div>}
        </div>
      </Card>
    </div>
  );
}
