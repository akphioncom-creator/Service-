import React, { useState, useEffect } from 'react';
import { StyleSheet, Text, View, TextInput, TouchableOpacity, ScrollView, Keyboard, ActivityIndicator } from 'react-native';
import { loginWithPassword } from './serverApi';

const FIRST_TIME_SENTINEL = '__FIRST_TIME_NO_PASSWORD__';

// বাংলা সংখ্যা (০-৯) লিখলেও ইংরেজি সংখ্যায় (0-9) রূপান্তর করবে
const toEnglishDigits = (text) =>
  String(text).replace(/[০-৯]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x09e6 + 48));

// প্রথমবার সার্ভারে কোনো পাসওয়ার্ড সেট করা না থাকলে পাসওয়ার্ড ছাড়াই সরাসরি ঢুকতে দেবে;
// পরে সেটিংস থেকে পাসওয়ার্ড সেট করলে তখন থেকে পাসওয়ার্ড চাইবে।
export default function LoginScreen({ onLoginSuccess }) {
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [checkingFirstTime, setCheckingFirstTime] = useState(true);

  useEffect(() => {
    let isActive = true;

    const tryFirstTimeEnter = async () => {
      const result = await loginWithPassword(FIRST_TIME_SENTINEL);
      if (!isActive) return;

      if (result.ok) {
        if (onLoginSuccess) onLoginSuccess();
        return;
      }

      setCheckingFirstTime(false);
    };

    tryFirstTimeEnter();
    return () => {
      isActive = false;
    };
  }, [onLoginSuccess]);

  const handleLogin = async () => {
    const cleanPassword = toEnglishDigits(password).trim();
    if (loading || !cleanPassword) return;

    Keyboard.dismiss();
    setLoading(true);
    setError('');

    const result = await loginWithPassword(cleanPassword);

    setLoading(false);
    if (result.ok) {
      setPassword('');
      if (onLoginSuccess) onLoginSuccess();
    } else {
      setError(result.message);
      setPassword('');
    }
  };

  if (checkingFirstTime) {
    return (
      <View style={styles.checkingContainer}>
        <ActivityIndicator size="large" color="#1A365D" />
        <Text style={styles.checkingTitle}>Smart Service</Text>
        <Text style={styles.checkingSub}>সার্ভারের সাথে সংযোগ হচ্ছে...</Text>
      </View>
    );
  }

  return (
    <ScrollView
      contentContainerStyle={styles.container}
      keyboardShouldPersistTaps="handled"
    >
      <View style={styles.box}>
        <Text style={styles.title}>Smart Service</Text>
        <Text style={styles.subtitle}>চালিয়ে যেতে পাসওয়ার্ড দিন</Text>

        <View style={[styles.inputWrapper, error ? styles.inputError : null]}>
          <TextInput
            style={styles.input}
            placeholder="পাসওয়ার্ড"
            placeholderTextColor="#999"
            value={password}
            onChangeText={(text) => {
              setPassword(toEnglishDigits(text));
              if (error) setError('');
            }}
            secureTextEntry={!showPassword}
            keyboardType="default"
            autoCapitalize="none"
            autoCorrect={false}
            autoFocus
            editable={!loading}
            onSubmitEditing={handleLogin}
            returnKeyType="done"
          />
          <TouchableOpacity
            style={styles.toggleBtn}
            onPress={() => setShowPassword((prev) => !prev)}
            disabled={loading}
          >
            <Text style={styles.toggleText}>{showPassword ? 'লুকান' : 'দেখুন'}</Text>
          </TouchableOpacity>
        </View>

        {error ? <Text style={styles.errorText}>{error}</Text> : null}

        <TouchableOpacity
          style={[styles.btn, (!password.trim() || loading) && styles.btnDisabled]}
          onPress={handleLogin}
          disabled={!password.trim() || loading}
        >
          {loading ? <ActivityIndicator color="#fff" /> : <Text style={styles.btnText}>লগইন</Text>}
        </TouchableOpacity>
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  checkingContainer: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    padding: 20,
  },
  checkingTitle: {
    fontSize: 22,
    fontWeight: 'bold',
    color: '#1A365D',
    marginTop: 14,
  },
  checkingSub: {
    fontSize: 14,
    color: '#666',
    marginTop: 6,
  },
  container: { flexGrow: 1, justifyContent: 'center', alignItems: 'center', padding: 20 },
  box: {
    width: '100%',
    maxWidth: 380,
    backgroundColor: '#fff',
    borderRadius: 12,
    padding: 24,
    borderWidth: 1,
    borderColor: '#e0e0e0',
    elevation: 3,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.1,
    shadowRadius: 4,
  },
  title: { fontSize: 24, fontWeight: 'bold', color: '#1A365D', textAlign: 'center' },
  subtitle: { fontSize: 14, color: '#666', textAlign: 'center', marginTop: 6, marginBottom: 22 },
  inputWrapper: {
    flexDirection: 'row',
    alignItems: 'center',
    height: 50,
    borderWidth: 1,
    borderColor: '#ced4da',
    borderRadius: 8,
    backgroundColor: '#f8f9fa',
    paddingHorizontal: 12,
  },
  input: {
    flex: 1,
    fontSize: 18,
    color: '#000',
    textAlign: 'center',
    letterSpacing: 3,
  },
  toggleBtn: {
    paddingHorizontal: 8,
    paddingVertical: 6,
  },
  toggleText: {
    fontSize: 13,
    color: '#1A365D',
    fontWeight: 'bold',
  },
  inputError: { borderColor: '#dc3545' },
  errorText: { color: '#dc3545', fontSize: 13, textAlign: 'center', marginTop: 8 },
  btn: { backgroundColor: '#1A365D', paddingVertical: 13, borderRadius: 8, alignItems: 'center', marginTop: 18 },
  btnDisabled: { opacity: 0.5 },
  btnText: { color: '#fff', fontSize: 16, fontWeight: 'bold' },
});
