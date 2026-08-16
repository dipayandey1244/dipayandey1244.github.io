/**
 * Network Fault & Traffic Simulator for Inter-System Webhook Delivery
 */

const networkConfig = {
  latencyMs: 100,
  packetDropRate: 0.0,    // 0.0 to 1.0 (e.g. 0.3 = 30% timeout)
  simulate500Rate: 0.0,   // 0.0 to 1.0 (e.g. 0.2 = 20% server error)
  tamperSignature: false  // If true, corrupts HMAC signature
};

const networkLogs = [];

function logNetworkEvent(event) {
  const logEntry = {
    id: `NET-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
    timestamp: new Date().toISOString(),
    ...event
  };
  networkLogs.unshift(logEntry);
  if (networkLogs.length > 100) networkLogs.pop();
  return logEntry;
}

function getNetworkLogs() {
  return networkLogs;
}

function updateNetworkConfig(newConfig) {
  Object.assign(networkConfig, newConfig);
  return networkConfig;
}

function getNetworkConfig() {
  return { ...networkConfig };
}

/**
 * Executes HTTP POST call from System A (Port 4001) to System B (Port 4002) through simulated network wire.
 */
async function sendInterSystemWebhook(destinationUrl, headers, payload) {
  // 1. Simulate Network Latency
  if (networkConfig.latencyMs > 0) {
    await new Promise(r => setTimeout(r, networkConfig.latencyMs));
  }

  // 2. Simulate Packet Drop / Gateway Timeout
  if (Math.random() < networkConfig.packetDropRate) {
    const errorLog = logNetworkEvent({
      url: destinationUrl,
      status: 'FAILED',
      statusCode: 504,
      statusText: 'GATEWAY_TIMEOUT (Network Loss)',
      payload,
      headersSent: headers,
      error: 'Connection dropped / packet lost on network wire'
    });
    const err = new Error('504 GATEWAY_TIMEOUT: Network packet lost on wire');
    err.networkLog = errorLog;
    throw err;
  }

  // 3. Simulate System B Crash 500
  if (Math.random() < networkConfig.simulate500Rate) {
    const errorLog = logNetworkEvent({
      url: destinationUrl,
      status: 'FAILED',
      statusCode: 500,
      statusText: 'INTERNAL_SERVER_ERROR (System B Crash)',
      payload,
      headersSent: headers,
      error: 'System B internal error (simulated)'
    });
    const err = new Error('500 INTERNAL_SERVER_ERROR: System B unexpected failure');
    err.networkLog = errorLog;
    throw err;
  }

  // 4. Tamper HMAC Signature if requested
  const finalHeaders = { ...headers };
  if (networkConfig.tamperSignature && finalHeaders['x-signature']) {
    finalHeaders['x-signature'] = 'CORRUPTED_HMAC_SIGNATURE_TAMPERED_HASH_999999';
  }

  // 5. Send real HTTP POST request to System B (Port 4002)
  try {
    const response = await fetch(destinationUrl, {
      method: 'POST',
      headers: finalHeaders,
      body: JSON.stringify(payload)
    });

    const responseText = await response.text();
    let responseData;
    try {
      responseData = JSON.parse(responseText);
    } catch {
      responseData = { raw: responseText };
    }

    if (!response.ok) {
      logNetworkEvent({
        url: destinationUrl,
        status: 'HTTP_ERROR',
        statusCode: response.status,
        statusText: response.statusText,
        headersSent: finalHeaders,
        payload,
        error: responseData.error || responseText
      });
      const err = new Error(`HTTP ${response.status}: ${responseData.error || responseText}`);
      err.statusCode = response.status;
      err.data = responseData;
      throw err;
    }

    logNetworkEvent({
      url: destinationUrl,
      status: 'SUCCESS',
      statusCode: 200,
      statusText: 'OK',
      headersSent: finalHeaders,
      payload,
      response: responseData
    });

    return responseData;
  } catch (err) {
    if (!err.statusCode) {
      logNetworkEvent({
        url: destinationUrl,
        status: 'CONNECTION_FAILED',
        statusCode: 503,
        statusText: 'SERVICE_UNAVAILABLE',
        headersSent: finalHeaders,
        payload,
        error: err.message
      });
    }
    throw err;
  }
}

module.exports = {
  networkConfig,
  updateNetworkConfig,
  getNetworkConfig,
  logNetworkEvent,
  getNetworkLogs,
  sendInterSystemWebhook
};
