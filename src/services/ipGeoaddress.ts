import axios from 'axios';

interface GeoAddressResponse {
  display_name: string;
  address: {
    road?: string;
    city?: string;
    state?: string;
    country?: string;
    postcode?: string;
    zone?: string;
  };
}

interface RandomUserResponse {
  results: [
    {
      name: {
        first: string;
        last: string;
      };
      phone: string;
    },
  ];
}

interface CompleteLocationInfo {
  geoAddress: GeoAddressResponse;
  userInfo: {
    firstName: string;
    lastName: string;
    phone: string;
  };
}

/**
 * 获取完整的位置和用户信息
 * @param ip IP地址
 * @returns 返回地理位置详细信息和随机用户信息
 */
export async function getCompleteLocationInfo(
  ip: string,
): Promise<CompleteLocationInfo> {
  try {
    // 1. 根据IP获取经纬度
    const { latitude, longitude, ...address } = await getIpGeoAddress(ip);

    // 2. 根据经纬度获取地址信息
    const road = await getGeoAddress(latitude, longitude);

    // 3. 获取随机用户信息
    const userInfo = await getRandomUser();

    return {
      ...address,
      ...road,
      ...userInfo,
    };
  } catch (error) {
    console.error('获取完整位置信息失败:', error);
    throw error;
  }
}

/**1
 * 根据IP地址获取地理位置信息
 * @param ip IP地址
 * @returns 返回经纬度信息
 */
export async function getIpGeoAddress(ip: string): Promise<any> {
  try {
    const response = await axios.get(`https://ipapi.co/${ip}/json/`);
    const {
      latitude,
      longitude,
      country_code: countryCode,
      region_code: stateCode,
      postal: postalCode,
      city,
      region,
      country,
      country_name: countryName,
    } = response.data;

    return {
      latitude,
      longitude,
      countryCode,
      stateCode,
      postalCode,
      city,
      region,
      country,
      countryName,
    };
  } catch (error) {
    console.error('获取IP地理位置信息失败:', error);
    return {};
  }
}

/**
 * 根据经纬度获取地址信息
 * @param latitude 纬度
 * @param longitude 经度
 * @returns 返回地址详细信息
 */
async function getGeoAddress(
  latitude: number,
  longitude: number,
): Promise<any> {
  try {
    const response = await axios.get(
      `https://nominatim.openstreetmap.org/reverse`,
      {
        params: {
          lat: latitude,
          lon: longitude,
          format: 'json',
          'accept-language': 'en',
        },
        headers: {
          'User-Agent': 'FoodApp/1.0',
        },
      },
    );

    const { address } = response.data;

    return {
      road: address.road,
    };
  } catch (error) {
    console.error('获取地理位置详细信息失败:', error);
    throw error;
  }
}

export interface ReverseGeocodeResult {
  displayName: string;
  address: Record<string, any>;
}

let lastReverseGeocodeAt = 0;

export async function reverseGeocodeCoordinates(
  latitude: number,
  longitude: number,
): Promise<ReverseGeocodeResult | null> {
  const waitMs = lastReverseGeocodeAt + 1100 - Date.now();
  if (waitMs > 0) {
    await new Promise((resolve) => setTimeout(resolve, waitMs));
  }
  lastReverseGeocodeAt = Date.now();
  try {
    const response = await axios.get(
      'https://nominatim.openstreetmap.org/reverse',
      {
        params: {
          lat: latitude,
          lon: longitude,
          format: 'jsonv2',
          zoom: 10,
          addressdetails: 1,
          'accept-language': 'zh-CN',
        },
        headers: {
          'User-Agent': 'HookupLocalImport/1.0',
        },
        timeout: 10000,
      },
    );
    const data = response.data || {};
    return {
      displayName: String(data.display_name || ''),
      address:
        data.address && typeof data.address === 'object' ? data.address : {},
    };
  } catch (error: any) {
    console.error('经纬度反查地址失败:', error?.message || error);
    return null;
  }
}

/**
 * 获取随机用户信息
 * @returns 返回用户名和电话信息
 */
export async function getRandomUser(): Promise<{
  firstName: string;
  lastName: string;
  phone: string;
  password: string;
}> {
  try {
    const response = await axios.get<RandomUserResponse>(
      'https://randomuser.me/api/',
      {
        params: {
          nat: 'US',
          inc: 'name,phone,id',
        },
      },
    );

    const { first, last } = response.data.results[0].name;
    let { phone } = response.data.results[0];

    // 处理phone为国际号码格式（不带+号），如 17782330959
    phone = phone.replace(/[^\d]/g, ''); // 移除所有非数字字符
    if (phone.length === 10) {
      phone = '1' + phone;
    } else if (phone.length === 11 && phone.startsWith('1')) {
      // already correct
    } else if (!phone.startsWith('1')) {
      phone = '1' + phone; // fallback
    }

    // 随机密码
    const password = Math.random().toString(36).slice(-8);

    return {
      firstName: first,
      lastName: last,
      phone,
      password,
    };
  } catch (error) {
    console.error('获取随机用户信息失败:', error);
    throw error;
  }
}
