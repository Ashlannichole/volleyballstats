import React from 'react';
import { StyleSheet, View, Text } from 'react-native';
import { WebView } from 'react-native-webview';

const APP_URL = 'https://volleyballstats-virid.vercel.app/';

export default function App() {
  return (
    <View style={styles.fill}>
      <WebView
        source={{ uri: APP_URL }}
        style={styles.fill}
        javaScriptEnabled
        domStorageEnabled
        onError={(e) => console.log('WebView error:', e.nativeEvent)}
        onHttpError={(e) => console.log('HTTP error:', e.nativeEvent.statusCode)}
        onLoad={() => console.log('Loaded')}
        renderError={(errorName) => (
          <View style={styles.errorBox}>
            <Text style={styles.errorText}>Load error: {errorName}</Text>
          </View>
        )}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1, backgroundColor: '#ffffff' },
  errorBox: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 32 },
  errorText: { fontSize: 16, color: 'red', textAlign: 'center' },
});
