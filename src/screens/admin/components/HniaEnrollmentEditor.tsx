import React, { useEffect, useState } from 'react';
import { Image, KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { Calendar, Camera, GraduationCap, Phone, Search, UserRound, Wallet, X } from 'lucide-react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import * as ImagePicker from 'expo-image-picker';
import { adminService } from '../../../services/api';

const decimalAmount = (value: string) =>
  /^\d+(?:[.,]\d{1,3})?$/.test(value) && Number(value.replace(',', '.')) <= 1000000;
const monthLabel = (period: string) => new Date(`${period}-01T12:00:00Z`).toLocaleDateString('fr-FR', { month: 'long', year: 'numeric', timeZone: 'UTC' });

type Parent = { id: string; name: string; surname: string };

export default function HniaEnrollmentEditor({ args, onClose, onReview }: {
  args: Record<string, unknown>;
  onClose: () => void;
  onReview: (edits: Record<string, unknown>) => void;
}) {
  const insets = useSafeAreaInsets();
  const [values, setValues] = useState(() => Object.fromEntries(Object.entries(args).filter(([, value]) =>
    typeof value === 'string' || typeof value === 'number').map(([key, value]) => [key, String(value)])));
  const [classes, setClasses] = useState<{ id: number; name: string }[]>([]);
  const [tuitionPeriods, setTuitionPeriods] = useState<string[]>([]);
  const [customFee, setCustomFee] = useState(args.customTuition !== undefined && args.customTuition !== null);
  const [monthlyFees, setMonthlyFees] = useState<Record<string, string>>(() => Object.fromEntries(
    (Array.isArray(args.tuitionOverrides) ? args.tuitionOverrides : []).map(({ period, amount }) => [period, String(amount)]),
  ));
  const [query, setQuery] = useState('');
  const [parents, setParents] = useState<Parent[]>([]);
  const [parentLabel, setParentLabel] = useState('');
  const [photo, setPhoto] = useState<ImagePicker.ImagePickerAsset | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [optionsError, setOptionsError] = useState('');
  const update = (key: string, value: string) => setValues(current => ({ ...current, [key]: value }));

  useEffect(() => {
    let current = true;
    adminService.fetchEnrollmentOptions().then(result => {
      if (!current) return;
      setClasses(result.classes ?? []);
      setTuitionPeriods(result.tuitionPeriods ?? []);
    }).catch(() => {
      if (current) setOptionsError('Impossible de charger les classes. Vous pouvez saisir le nom de la classe.');
    });
    return () => { current = false; };
  }, []);

  useEffect(() => {
    if (query.trim().length < 2) return;
    let current = true;
    const timer = setTimeout(() => {
      adminService.fetchEnrollmentOptions(query.trim()).then(result => {
        if (current) setParents(result.parents ?? []);
      }).catch(() => { if (current) setError('Impossible de rechercher le parent. Réessayez.'); });
    }, 300);
    return () => { current = false; clearTimeout(timer); };
  }, [query]);

  const pickPhoto = async () => {
    try {
      const result = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], quality: 0.8 });
      if (!result.canceled && result.assets[0]) setPhoto(result.assets[0]);
    } catch {
      setError('Impossible d’ouvrir la galerie.');
    }
  };

  const submit = async () => {
    const name = values.name?.trim();
    const surname = values.surname?.trim();
    if (!name || !surname || !values.sex) {
      setError('Renseignez le prénom, le nom et le sexe.');
      return;
    }
    const birthday = values.birthday?.trim();
    if (birthday && !/^\d{4}-\d{2}-\d{2}$/.test(birthday)) {
      setError('Saisissez la date de naissance au format AAAA-MM-JJ.');
      return;
    }
    const fee = values.customTuition?.trim();
    if ((customFee && !decimalAmount(fee ?? '')) || Object.values(monthlyFees).some(value => !decimalAmount(value.trim()))) {
      setError('Saisissez un tarif entre 0 et 1 000 000 DT.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const edits: Record<string, unknown> = { name, surname, sex: values.sex };
      for (const key of ['birthday', 'nationalId', 'phone', 'address', 'className', 'parentNameOrPhone', 'img']) {
        if (key in values && values[key] !== args[key]) edits[key] = values[key].trim() || null;
      }
      if (customFee && fee) edits.customTuition = Number(fee.replace(',', '.'));
      else if (args.customTuition !== undefined) edits.customTuition = null;
      if (Object.keys(monthlyFees).length || Array.isArray(args.tuitionOverrides)) {
        edits.tuitionOverrides = Object.entries(monthlyFees).map(([period, amount]) => ({
          period, amount: Number(amount.trim().replace(',', '.')),
        }));
      }
      if (photo) {
        edits.img = await adminService.uploadFile(photo.uri, 'enrollment-photo', photo.mimeType ?? 'image/jpeg');
        if (!edits.img) throw new Error('Photo indisponible');
      }
      onReview(edits);
    } catch {
      setError('Impossible d’ajouter la photo. Réessayez ou retirez-la.');
    } finally {
      setBusy(false);
    }
  };

  const field = (key: string, label: string, placeholder?: string, keyboardType?: 'decimal-pad' | 'phone-pad') => (
    <View key={key} style={styles.field}>
      <Text style={styles.label}>{label}</Text>
      <TextInput accessibilityLabel={label} value={values[key] ?? ''} onChangeText={value => update(key, value)}
        style={styles.input} keyboardType={keyboardType} placeholder={placeholder} placeholderTextColor="#64748b" />
    </View>
  );
  const choice = (key: string, value: string, label: string) => {
    const selected = (values[key] ?? '') === value;
    return <Pressable key={value} accessibilityLabel={label} accessibilityRole="button" accessibilityState={{ selected }}
      onPress={() => update(key, value)} style={[styles.choice, selected && styles.selected]}>
      <Text style={styles.label}>{label}</Text>
    </Pressable>;
  };

  const heading = (label: string, Icon: typeof UserRound) => (
    <View style={styles.sectionHeading}>
      <Icon size={18} color="#2449d8" />
      <Text accessibilityRole="header" style={styles.sectionTitle}>{label}</Text>
    </View>
  );

  return (
    <Modal animationType="slide" onRequestClose={onClose}>
      <KeyboardAvoidingView style={[styles.screen, { paddingTop: insets.top }]} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <View style={styles.header}>
          <View style={styles.headerIcon}><UserRound size={20} color="#2449d8" /></View>
          <View style={styles.headerText}>
            <Text accessibilityRole="header" style={styles.title}>Ajouter un élève</Text>
            <Text style={styles.hint}>Les champs marqués * sont obligatoires.</Text>
          </View>
          <Pressable accessibilityRole="button" accessibilityLabel="Fermer la fiche" onPress={onClose} style={styles.close}>
            <X size={21} color="#475569" />
          </Pressable>
        </View>
        <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.fields}>
          {heading('Identité de l’élève', UserRound)}
          {field('name', 'Prénom *')}
          {field('surname', 'Nom de famille *')}
          <Text style={styles.label}>Sexe *</Text>
          <View style={styles.choices}>{choice('sex', 'MALE', 'Garçon')}{choice('sex', 'FEMALE', 'Fille')}</View>
          <View style={styles.inlineHint}><Calendar size={16} color="#2449d8" /><Text style={styles.hint}>Date au format AAAA-MM-JJ</Text></View>
          {field('birthday', 'Date de naissance', 'AAAA-MM-JJ')}
          {field('nationalId', 'Identifiant unique')}
          <Text style={styles.label}>Photo de profil</Text>
          {!!(photo?.uri || values.img) && <Image source={{ uri: photo?.uri || values.img }} style={styles.photo} accessibilityLabel="Photo choisie" />}
          <View style={styles.choices}>
            <Pressable style={styles.upload} accessibilityRole="button" onPress={pickPhoto}><Camera size={18} color="#2449d8" /><Text style={styles.label}>{photo || values.img ? 'Changer la photo' : 'Ajouter une photo'}</Text></Pressable>
            {!!(photo || values.img) && <Pressable style={styles.choice} accessibilityRole="button" onPress={() => { setPhoto(null); update('img', ''); }}><Text style={styles.label}>Retirer</Text></Pressable>}
          </View>
          {heading('Scolarité et responsable', GraduationCap)}
          {field('className', 'Classe', 'Non affecté(e)')}
          {!!optionsError && <Text>{optionsError}</Text>}
          <View style={styles.choices}>{choice('className', '', 'Non affecté(e)')}{classes.map(group => choice('className', group.name, group.name))}</View>
          <View style={styles.inlineHint}><Search size={16} color="#2449d8" /><Text style={styles.label}>Parent</Text></View>
          {!!values.parentNameOrPhone && <Pressable style={styles.choice} accessibilityRole="button" onPress={() => { update('parentNameOrPhone', ''); setParentLabel(''); }}>
            <Text style={styles.label}>{parentLabel || 'Parent sélectionné'} · Retirer</Text>
          </Pressable>}
          <TextInput accessibilityLabel="Rechercher un parent" style={styles.input} value={query}
            placeholder="Nom ou téléphone" placeholderTextColor="#64748b"
            onChangeText={value => { setParents([]); setQuery(value); }} />
          {parents.map(parent => <Pressable key={parent.id} accessibilityRole="button" style={styles.choice} onPress={() => {
            update('parentNameOrPhone', parent.id);
            setParentLabel(`${parent.name} ${parent.surname}`);
            setQuery('');
            setParents([]);
          }}><Text style={styles.label}>{parent.name} {parent.surname}</Text></Pressable>)}
          {heading('Coordonnées', Phone)}
          {field('phone', 'Téléphone', undefined, 'phone-pad')}
          {field('address', 'Adresse')}
          {heading('Frais de scolarité', Wallet)}
          <Pressable accessibilityRole="checkbox" accessibilityState={{ checked: customFee }}
            style={[styles.choice, customFee && styles.selected]} onPress={() => setCustomFee(value => !value)}>
            <Text style={styles.label}>Frais de scolarité spéciaux</Text>
          </Pressable>
          {customFee && field('customTuition', 'Tarif mensuel (DT)', '0,000', 'decimal-pad')}
          <Text style={styles.sectionTitle}>Tarifs par mois</Text>
          <Text style={styles.hint}>Le tarif habituel s’applique aux mois sans dérogation. Un montant de 0 DT est accepté.</Text>
          {[...new Set([...tuitionPeriods, ...Object.keys(monthlyFees)])].map(period => {
            const selected = period in monthlyFees;
            const label = monthLabel(period);
            return <View key={period} style={styles.month}>
              <Pressable accessibilityRole="checkbox" accessibilityLabel={label} accessibilityState={{ checked: selected }}
                style={styles.monthChoice} onPress={() => setMonthlyFees(current => {
                  const next = { ...current };
                  if (period in next) delete next[period];
                  else next[period] = '';
                  return next;
                })}>
                <Text style={styles.label}>{selected ? '☑' : '☐'}  {label}</Text>
                {!selected && <Text style={styles.hint}>Normal</Text>}
              </Pressable>
              {selected && <TextInput accessibilityLabel={`Tarif ${label} (DT)`} style={[styles.input, styles.monthInput]}
                keyboardType="decimal-pad" placeholder="DT" placeholderTextColor="#64748b"
                value={monthlyFees[period]} onChangeText={value => setMonthlyFees(current => ({ ...current, [period]: value }))} />}
            </View>;
          })}
        </ScrollView>
        <View style={[styles.footer, { paddingBottom: Math.max(insets.bottom, 16) }]}>
          {!!error && <Text accessibilityRole="alert" style={styles.error}>{error}</Text>}
          <View style={styles.choices}>
            <Pressable style={styles.choice} accessibilityRole="button" onPress={onClose} disabled={busy}><Text style={styles.label}>Fermer</Text></Pressable>
            <Pressable style={styles.primary} accessibilityLabel="Vérifier la fiche" accessibilityRole="button" onPress={submit} disabled={busy}><Text style={styles.primaryText}>{busy ? 'Préparation…' : 'Vérifier la fiche'}</Text></Pressable>
          </View>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: '#fff' },
  header: { paddingHorizontal: 16, paddingVertical: 12, borderBottomWidth: 1, borderColor: '#e2e8f0', flexDirection: 'row', alignItems: 'center', gap: 12 },
  headerIcon: { width: 42, height: 42, alignItems: 'center', justifyContent: 'center', borderRadius: 12, backgroundColor: '#eef2ff' },
  headerText: { flex: 1, gap: 4 },
  close: { minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' },
  hint: { color: '#475569', fontSize: 13 },
  sectionHeading: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingTop: 16, marginTop: 6, borderTopWidth: 1, borderColor: '#e2e8f0' },
  sectionTitle: { color: '#172554', fontSize: 16, fontWeight: '700' },
  inlineHint: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  upload: { flex: 1, minHeight: 50, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, borderColor: '#94a3b8', borderWidth: 1, borderStyle: 'dashed', borderRadius: 10, backgroundColor: '#f8fafc' },
  month: { flexDirection: 'row', alignItems: 'center', gap: 8, borderWidth: 1, borderColor: '#dbe3ef', borderRadius: 10, paddingHorizontal: 10 },
  monthChoice: { flex: 1, minHeight: 48, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 6 },
  monthInput: { width: 76, minHeight: 44, marginVertical: 4 },
  title: { fontSize: 21, color: '#0f172a', fontWeight: '700' },
  fields: { padding: 20, gap: 12 },
  field: { gap: 6 },
  label: { color: '#1e293b', fontWeight: '600' },
  input: { minHeight: 46, borderColor: '#cbd5e1', borderWidth: 1, borderRadius: 10, paddingHorizontal: 12, color: '#0f172a' },
  choices: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  choice: { minHeight: 44, justifyContent: 'center', borderColor: '#cbd5e1', borderWidth: 1, borderRadius: 10, paddingHorizontal: 12 },
  selected: { backgroundColor: '#dbeafe', borderColor: '#2563eb' },
  photo: { width: 76, height: 76, borderRadius: 12 },
  footer: { padding: 16, borderTopWidth: 1, borderColor: '#e2e8f0', gap: 8 },
  error: { color: '#b91c1c' },
  primary: { minHeight: 44, justifyContent: 'center', backgroundColor: '#0055d4', paddingHorizontal: 14, borderRadius: 10 },
  primaryText: { color: '#fff', fontWeight: '700' },
});
