import React from 'react';
import { StyleSheet, View, Text } from 'react-native';
import { WebView } from 'react-native-webview';

const APP_URL = 'https://volleyballstats-virid.vercel.app/';

export default function App() {
  return (
    <View style={styles.fill}>
      <WebView
        source={{ html: '<html><body style="background:white;display:flex;align-items:center;justify-content:center;height:100vh"><h1 style="color:green;font-size:48px;text-align:center">WebView Works!</h1></body></html>' }}
        style={styles.fill}
        javaScriptEnabled
      />
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1, backgroundColor: '#ffffff' },
  errorBox: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 32 },
  errorText: { fontSize: 16, color: 'red', textAlign: 'center' },
});
