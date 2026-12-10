<?php
/**
 * AYAKA STORE — PHP SDK resmi untuk REST API v1.
 *
 * Kebutuhan: PHP 7.4+ dengan ekstensi cURL dan JSON.
 *
 * Contoh:
 *   require 'ayaka.php';
 *   $ayaka = new \Ayaka\AyakaClient(getenv('AYAKA_API_KEY'), 'https://ayakastore-panel.vercel.app');
 *   $services = $ayaka->services();
 *
 * Simpan API key di environment variable. Jangan menaruh API key di kode yang dipublikasikan
 * atau di JavaScript sisi browser.
 */

namespace Ayaka;

class AyakaException extends \Exception
{
    /** @var string Kode error API, mis. INVALID_API_KEY, OUT_OF_STOCK, RATE_LIMITED */
    public $errorCode;
    /** @var int HTTP status */
    public $httpStatus;
    /** @var string|null request_id dari server, sertakan saat menghubungi admin */
    public $requestId;
    /** @var array Detail validasi (field, message) */
    public $details;
    /** @var int|null Detik tunggu untuk RATE_LIMITED */
    public $retryAfter;

    public function __construct(string $message, string $errorCode = 'UNKNOWN_ERROR', int $httpStatus = 0,
                                ?string $requestId = null, array $details = [], ?int $retryAfter = null)
    {
        parent::__construct($message, $httpStatus);
        $this->errorCode = $errorCode;
        $this->httpStatus = $httpStatus;
        $this->requestId = $requestId;
        $this->details = $details;
        $this->retryAfter = $retryAfter;
    }
}

class AyakaClient
{
    const VERSION = '1.0.0';

    /** @var string */
    private $apiKey;
    /** @var string */
    private $baseUrl;
    /** @var int */
    private $timeout;
    /** @var int */
    private $maxRetries;

    /**
     * @param string $apiKey     API key berformat ayaka_live_xxx
     * @param string $baseUrl    URL situs AYAKA STORE, mis. https://ayakastore-panel.vercel.app
     * @param int    $timeout    Timeout request (detik)
     * @param int    $maxRetries Retry otomatis untuk 429/5xx pada request GET (dan POST ber-idempotency key)
     */
    public function __construct(string $apiKey, string $baseUrl = 'https://ayakastore-panel.vercel.app', int $timeout = 20, int $maxRetries = 2)
    {
        if (!preg_match('/^ayaka_live_[A-Za-z0-9]{20,64}$/', $apiKey)) {
            throw new AyakaException('Format API key tidak valid (harus ayaka_live_xxx)', 'INVALID_API_KEY');
        }
        if (!function_exists('curl_init')) {
            throw new AyakaException('Ekstensi PHP cURL wajib diaktifkan', 'MISSING_EXTENSION');
        }
        $this->apiKey = $apiKey;
        $this->baseUrl = rtrim($baseUrl, '/') . '/api/v1';
        $this->timeout = $timeout;
        $this->maxRetries = max(0, $maxRetries);
    }

    /** Daftar layanan yang tersedia. $category: app-premium | game-topup | smm-panel */
    public function services(?string $category = null): array
    {
        return $this->request('GET', '/services', $category ? ['category' => $category] : []);
    }

    /** Detail satu layanan. */
    public function service(string $id): array
    {
        return $this->request('GET', '/services/' . rawurlencode($id));
    }

    /** Saldo akun: ['balance' => float, 'currency' => 'IDR'] */
    public function balance(): array
    {
        return $this->request('GET', '/balance');
    }

    /**
     * Membuat pesanan baru. Status awal PENDING atau PROCESSING — bukan SUCCESS.
     *
     * @param string      $service        ID layanan dari services()
     * @param int         $quantity       Jumlah (lihat min/max layanan)
     * @param array       $target         Data tujuan sesuai 'fields' layanan, mis. ['email' => '...']
     * @param string|null $link           URL target (layanan SMM)
     * @param string|null $idempotencyKey Kunci unik pesanan untuk mencegah duplikasi saat retry
     */
    public function order(string $service, int $quantity = 1, array $target = [], ?string $link = null,
                          ?string $idempotencyKey = null): array
    {
        if ($quantity < 1) {
            throw new AyakaException('quantity minimal 1', 'VALIDATION_ERROR');
        }
        $body = ['service' => $service, 'quantity' => $quantity, 'target' => (object) array_map('strval', $target)];
        if ($link !== null) {
            $body['link'] = $link;
        }
        if ($idempotencyKey !== null) {
            $body['idempotency_key'] = $idempotencyKey;
        }
        return $this->request('POST', '/order', [], $body, $idempotencyKey !== null);
    }

    /** Status pesanan berdasarkan UUID atau nomor pesanan (AYK-...). */
    public function orderStatus(string $id): array
    {
        return $this->request('GET', '/order/' . rawurlencode($id));
    }

    /** Riwayat pesanan. $query: ['status' => 'PENDING', 'page' => 1, 'per_page' => 20] */
    public function orders(array $query = []): array
    {
        return $this->request('GET', '/orders', $query);
    }

    /** Kirim request dan kembalikan bagian "data" dari response. */
    private function request(string $method, string $path, array $query = [], ?array $body = null, bool $retrySafe = false): array
    {
        $url = $this->baseUrl . $path . ($query ? '?' . http_build_query($query) : '');
        $attempt = 0;
        $canRetry = $method === 'GET' || $retrySafe;

        while (true) {
            $attempt++;
            $headers = [];
            $ch = curl_init($url);
            $opts = [
                CURLOPT_CUSTOMREQUEST => $method,
                CURLOPT_RETURNTRANSFER => true,
                CURLOPT_TIMEOUT => $this->timeout,
                CURLOPT_CONNECTTIMEOUT => 10,
                CURLOPT_SSL_VERIFYPEER => true,
                CURLOPT_HTTPHEADER => [
                    'Authorization: Bearer ' . $this->apiKey,
                    'Accept: application/json',
                    'Content-Type: application/json',
                    'User-Agent: ayaka-php-sdk/' . self::VERSION,
                ],
                CURLOPT_HEADERFUNCTION => function ($ch, $line) use (&$headers) {
                    $parts = explode(':', $line, 2);
                    if (count($parts) === 2) {
                        $headers[strtolower(trim($parts[0]))] = trim($parts[1]);
                    }
                    return strlen($line);
                },
            ];
            if ($body !== null) {
                $opts[CURLOPT_POSTFIELDS] = json_encode($body, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
            }
            curl_setopt_array($ch, $opts);
            $raw = curl_exec($ch);
            $status = (int) curl_getinfo($ch, CURLINFO_HTTP_CODE);
            $curlErr = curl_error($ch);
            curl_close($ch);

            if ($raw === false) {
                if ($canRetry && $attempt <= $this->maxRetries) {
                    usleep(500000 * $attempt);
                    continue;
                }
                throw new AyakaException('Gagal terhubung ke AYAKA STORE: ' . $curlErr, 'NETWORK_ERROR');
            }

            $json = json_decode($raw, true);
            if (!is_array($json)) {
                throw new AyakaException('Response bukan JSON yang valid', 'INVALID_RESPONSE', $status);
            }
            if (!empty($json['success'])) {
                return $json['data'] ?? [];
            }

            $err = $json['error'] ?? [];
            $retryAfter = isset($headers['retry-after']) ? (int) $headers['retry-after'] : null;
            if ($canRetry && $attempt <= $this->maxRetries && ($status === 429 || $status >= 500)) {
                sleep(min(max($retryAfter ?? $attempt, 1), 10));
                continue;
            }
            throw new AyakaException(
                $err['message'] ?? 'Request gagal',
                $err['code'] ?? 'HTTP_' . $status,
                $status,
                $json['meta']['request_id'] ?? ($headers['x-request-id'] ?? null),
                $err['details'] ?? [],
                $retryAfter
            );
        }
    }
}
